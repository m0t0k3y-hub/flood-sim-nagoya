# 洪水シミュレーター（地理院標高 × PLATEAU）

地図で選んだ範囲について、国土地理院の標高タイルと PLATEAU の 3D 都市モデル（建築物）をブラウザでその場で取得し、浸水をシミュレーションする技術デモ。

- **方式A（バスタブ）**：水位を上げ、起点から連結する低地（または水位以下すべて）を浸水とする
- **建物ごとの浸水深**：PLATEAU 建物の地盤高と水位から算出し、階数と比べて「最上階まで浸水」を数える
- **答え合わせ**：建物属性にある公式の想定浸水深（L2：想定最大規模）との差を色と RMSE で表示
- 方式B（GPU 浅水流）は今後追加予定

## 構成

```
src/
  data/grid.ts        z15 ピクセルを1セル（約3.9m）とする解析グリッド
  data/gsi.ts         標高タイル（5mA→5mB→5mC→10m の順に補完）と空中写真
  data/plateau.ts     カタログ → 範囲にかかるタイルセットの葉 → 建物の外形・属性
  data/b3dm.ts        b3dm（バッチテーブル＋Draco 圧縮 glb）の解析、ECEF→経緯度
  data/catalog-types.ts  Worker と共有するカタログ軽量化処理
  sim/bathtub.ts      方式A
  view/scene.ts       three.js の表示（地形・水面・建物）
  view/picker.ts      Leaflet の範囲選択
worker/index.ts       Cloudflare Worker（/api/cities, /api/catalog。それ以外は静的アセット）
public/draco/         Draco デコーダ（three.js 同梱のもの）
```

### データの流れ
1. 地図の枠から範囲を決め、z15 のピクセル格子に合わせる
2. 地理院の標高タイル・空中写真を直接取得（CORS 可）
3. `/api/catalog?city=` で市区町村の建築物データセットを取得（Worker が約10MBのカタログを絞り、1日キャッシュ）。API が無い環境ではカタログを直接取得する
4. 各区のタイルセットを走査。PLATEAU の建築物は `refine: REPLACE` なので、範囲にかかる**いちばん深いタイル**だけを読む
5. b3dm を解析：Draco を展開し、頂点を ECEF→経緯度→ローカル座標にして、建物ごとに凸包を取る。高さ・階数・用途・想定浸水深はバッチテーブルから
6. 建物の `_zmin` は標高（T.P.）で入っており、地理院 DEM と整合する（ジオイド補正は不要）

## 開発

```bash
npm install
npm run dev          # Vite（http://localhost:5173）。API なしでも動く
npm run dev:api      # 別ターミナルで Worker（/api を Vite からプロキシ）
npm run preview      # ビルドして wrangler dev で本番に近い形で確認
```

## デプロイ（Cloudflare Workers）

手元から：

```bash
npx wrangler login
npm run deploy
```

GitHub 連携で自動デプロイする場合は、Cloudflare ダッシュボードの Workers & Pages からこのリポジトリをインポートし、ビルドコマンドに `npm run build`、デプロイコマンドに `npx wrangler deploy` を指定する。

## 既知の課題
- **建物タイルが重い**：1タイル約6MBのうち約2/3がバッチテーブルの `attributes`（入れ子の JSON）。2.5km 四方で約200MB。Worker 側で必要な列だけに絞る／建物データを軽量形式に変換してキャッシュする、などで大きく減らせる
- 建物外形は凸包による近似（L字の建物などは膨らむ）
- 水位一定の方式Aでは、決壊地点から下流へ傾く水面を再現できない（方式Bで対応予定）

## 出典
- [地理院タイル](https://maps.gsi.go.jp/development/ichiran.html)（標高タイル、シームレス空中写真、淡色地図）
- [3D都市モデル（Project PLATEAU）](https://www.mlit.go.jp/plateau/) 国土交通省 ／ [PLATEAU API](https://docs.plateauview.mlit.go.jp/api/)

防災上の判断には、各自治体のハザードマップを確認すること。

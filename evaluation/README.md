# 評価の再現と実験プロトコル

```bash
npm ci
npm run evaluate:regulatory
npm run evaluate:regulatory -- evaluation/my-observations.json
```

- `synthetic.json` は8件の架空ケースと段落単位の正解ラベル。対象サービス外、施行日前、例外、経過措置、番号移動、類似しただけの文書、文書間参照を含む。 `documentId:paragraphIndex` の段落番号は0始まり。
- 公開法令はe-Gov取得経路の動作確認に使用した。公開資料の正解付きデータと現場データは未収集。本体の合成評価には含めない。
- A は実務の担当者による確認と修正。B はモデルによる全体改訂。両方式の測定には、同一文書を使い、根拠確認に必要な情報をそろえ、割付順を交替させる。出力は手法名を隠して評価者が照合する。
- C は同じ日本語文字方針のcosine検索を単独で実行する検索ベースライン。閾値0.18を使う。LLMによる修正は外部観測が必要。
- D は同梱実装で、試験コードが架空のユーザー操作による承認を代行する。実務の確認時間として計上しない。
- 認識指標の陽性ラベルは直接・間接影響。保留候補はRecall@5の順位には含め、確定陽性には含めない。修正精度は期待する段落テキストに対して測る。根拠の正確性は版、ハッシュ、パス、引用の一致を確認する。分母が無い指標は `null`。
- 120分を基準とする60分・40分・30分は検証目標。業務時間には文書収集、取得失敗、判断、承認、差戻しと出力を含める。性能測定は、準備済みの合成コーパスを対象にした差分比較・検索・分類のみを30回ずつ計測する。
- B/Cにモデルを使う実験では、モデルID、バージョン、プロンプト、乱数条件、入力・出力トークンと課金根拠を観測データと一緒に保管する。通貨は実験内で統一する。

## 外部観測JSON

1レコードは1ケース・1方式。組織名や原本は外に送らず、合成ケースを使用する。 `null` は未測定を示す。 `edits` には修正した段落だけを格納する。手法Cの取得のみの観測は `edits:null` を使う。

```json
[
  {
    "method": "A", "fixtureId": "retention",
    "predicted": ["manual:1", "check:1"], "ranked": ["manual:1", "check:1"],
    "edits": {"manual:1": "架空市運営要領第3条に従う。点検記録は60日間保存する。"},
    "citationsCorrect": null, "citationsTotal": null, "unsupported": null,
    "reviewSeconds": null, "totalSeconds": null, "tokens": null, "apiCost": null,
    "inferenceMs": null, "manualEdits": null
  }
]
```

上のJSONは形式例で、測定結果には含まれない。Colabは `regulatory_colab.ipynb` を開き、秘密情報と実文書を除いたソースのZIPをアップロードして実行する。

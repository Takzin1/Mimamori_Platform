# PR #169 の再現結果

開発起点は PR #169 の head `ec7c2233633ac289939d19481c6ca9aa045b1bca`。元の追跡ブランチと作業ツリーは変更せず、独立したworktreeにPhase IIブランチを作成した。リポジトリ内の AGENTS.md は見つからなかった。

Cloud / Node 24.22.3。変更前にロック済みの依存関係をインストールし、型検査、Web 64件、AWS normalizer 4件、本番ビルド、既存Chromium E2Eが通過した。E2Eは合成データで承認・出力・監査、デモ間の分離、モバイル表示を確認した。最初の依存再利用はTurbopackのworktree外解決とLambdaのパッケージ不足で失敗したため、各ロックファイルからworktree内にインストールして再現した。

合成8ケース評価でCのF1 0.40、DのF1 1.00、Dの未変更セグメント保持率1.00。ローカル分析240回でp50 0.050ms、p95 0.189ms。 [評価の生データ](baseline-evaluation.json)

Next.js Pages Router、Supabase Auth、組織単位のJSONBスナップショットとSHA-256の追記監査。旧APIは組織所属を確認するが、組織内の権限を文書ごとに区切らない。検索は毎回文字bigram索引を作り、施行日と分析時のJST日付を比較する。DOCXは単一runの変更に限定する。生成処理は公開条文と局所置換を軸とし、任意のBedrock補助はe-Govの公開引用だけを受信する。

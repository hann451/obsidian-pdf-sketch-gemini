# pdf-sketch-gemini

iPad（Apple Pencil）および PC の Obsidian で動作する、PDF 手書き・範囲切り抜きホワイトボード・Gemini マルチモーダル連携プラグインです。

## 主な機能

- **PDF 範囲切り抜き & 無限ホワイトボードポップアップ**
  - PDF ビューアから選択矩形を高 DPI 補正付きで切り抜き（直接書き込みレイヤーも合成）
  - 2 本指ピンチズーム・無限パン、Apple Pencil 専用描画トグル、全画面切替、自動トリミング PNG 出力
- **Gemini API マルチモーダル連携 & ノート保存**
  - PDF 本体を Gemini Files API（Resumable Upload）でキャッシュ送信（15MB 以下は `inline_data` フォールバック対応）
  - 「PDF 全体 + 切り抜き PNG + 手書き PNG + 補足テキスト」を送信し、Markdown でレンダリング
  - 「画像付き保存」「AI 整形して保存」で `PDF Notes/assets/` へ画像を保存し、`PDF Notes/<PDF名>.md` へページリンク付きで追記
- **右側フローティング・ショートカットドック**
  - 画面右端に常駐・折りたたみ可能（「範囲切り取り」「PDF 直接書き込み」「新規 A4 ノート作成」）
- **PDF 直接書き込みレイヤー**
  - ページごとの正規化座標（`0〜1`）で `PDF Notes/ink/` へ JSON 自動保存（ペン・蛍光マーカー・消しゴム・戻す・Pencil 専用・全消去）
- **新規 A4 ノート作成モーダル**
  - 純 JS バイナリ生成による A4 PDF（5mm 方眼・5mm ドット・7mm 横罫線・白紙）または `PDF Templates/` のテンプレートから `A4 Notes/` に新規作成して直接書き込みモードを開始

## BRAT を使ったインストール手順（iPad / PC）

1. Obsidian にコミュニティプラグイン **BRAT**（Obsidian42 - BRAT）をインストールして有効化します。
2. BRAT の設定画面から **Add Beta plugin** を開き、`hann451/obsidian-pdf-sketch-gemini`（または `https://github.com/hann451/obsidian-pdf-sketch-gemini`）を登録します。
3. コミュニティプラグイン一覧から **pdf-sketch-gemini** を有効化します。
4. プラグイン設定画面で、Google AI Studio で取得した **Gemini API キー** を入力します。

## 日本語ガイド

- 画面と使い心地の紹介（無料記事）: https://note.com/hann451/n/n5adabc534377
- 導入・Gemini連携・おすすめ設定の手順ガイド（有料記事・200円）: https://note.com/hann451/n/n9d858d912a72

## セキュリティ上の注意

- 入力した Gemini API キーはローカル環境の設定ファイル（`data.json`）にのみ保存されます。
- `.gitignore` により `data.json`、`.env`、`*.key` などの機密ファイルは Git 管理から除外されています。

## リリース手順（開発者向け）

1. `manifest.json` の `version` と `versions.json` を新しいバージョン（例：`0.1.1`）に更新してコミットします。
2. 先頭に `v` を付けないバージョン番号タグ（例：`0.1.1`）を作成して Push します。
3. GitHub Actions（`.github/workflows/release.yml`）が自動実行され、`manifest.json`・`main.js`・`styles.css` の 3 ファイルを添付した GitHub Release が作成されます。

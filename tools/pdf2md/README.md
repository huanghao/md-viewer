# pdf2md

学术 PDF → 结构化 Markdown 工具。

## 安装

```bash
pip install -r requirements.txt
```

## 用法

```bash
python pdf2md.py paper.pdf

# 重新生成已有输出
python pdf2md.py paper.pdf --force
```

## 输出

```
paper/
  ├── manifest.json      # 元信息（版本、生成时间）
  ├── main.md            # 主文件（摘要 + 正文 + 参考文献）
  ├── meta.json          # 论文元信息（标题、作者等）
  ├── appendix.md        # 附录
  ├── toc.json           # PDF 目录
  ├── raw.md             # 原始输出（debug）
  └── audit.jsonl        # 章节定位记录
```

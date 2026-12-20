# subtitle.streamlit.app 的搬家提示頁。
# 這個 repo 現在是 TypeScript 靜態網站（在 web/），Streamlit 工具搬到 leonchanwy/SubtitleX。
import streamlit as st

NEW_SITE_URL = "https://subtitle.leonc.jp"
FALLBACK_URL = "https://subtitlex.streamlit.app"

st.set_page_config(page_title="AT字幕神器已搬家", page_icon="🎬")

st.title("🎬 AT字幕神器已經搬家")
st.warning("這個網址（subtitle.streamlit.app）已經停用，之後會關閉。")
st.markdown(
    f"""
### 新版網站

👉 **[{NEW_SITE_URL}]({NEW_SITE_URL})**

在瀏覽器裡執行，API key 只會留在你自己的瀏覽器。目前有：雙語字幕翻譯、時間軸同步、雙語字幕大小、錯字修正，其他工具陸續搬過去。

### Streamlit 備用版

還沒搬到新版的工具（ExactSub 精準字幕、Whisper 轉字幕），暫時可以用 **[{FALLBACK_URL}]({FALLBACK_URL})**。備用版之後也會關閉。
"""
)
st.link_button("前往新版網站", NEW_SITE_URL, type="primary")

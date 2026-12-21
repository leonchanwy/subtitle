# subtitle.streamlit.app 的搬家提示頁。
# 這個 repo 現在是「Audit 網頁版」TypeScript 靜態網站（在 web/），網址是 subtitle.leonc.jp。
import streamlit as st

NEW_SITE_URL = "https://subtitle.leonc.jp"
FALLBACK_URL = "https://subtitlex.streamlit.app"

st.set_page_config(page_title="字幕工具已搬家", page_icon="🎬")

st.title("🎬 字幕工具已經搬到新網站")
st.warning("這個網址（subtitle.streamlit.app）已經停用，之後會關閉。")
st.markdown(
    f"""
### 新網站：Audit 網頁版

👉 **[{NEW_SITE_URL}]({NEW_SITE_URL})**

在瀏覽器裡執行，API key 只會留在你自己的瀏覽器。所有工具都在新網站：影音轉字幕（含在影片上預覽斷句、原本的 ExactSub 精準字幕）、雙語字幕翻譯、錯字修正、時間軸同步、雙語字幕大小。

### Streamlit 備用版

新網站有問題時，暫時可以用 **[{FALLBACK_URL}]({FALLBACK_URL})**。備用版之後也會關閉。
"""
)
st.link_button("前往新網站", NEW_SITE_URL, type="primary")

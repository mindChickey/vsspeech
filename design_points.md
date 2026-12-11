# 设计要点

做一个vscode 扩展
可以用语音识别，输入文本
语音可以回放

不用实时识别
按空格开始结束
按页面上，按空格开始，按空格结束

用简体字
插入文件时，要加换行

当焦点在webview页面上，有高亮提示
高亮只需要一条横线边框

文本框不需要可编辑
按钮不要有焦点
按空格，就要用于开始和停止

支持识别这一句的时候，开始录制下一句

提示信息，不要造成画面上下抖动

按钮放在下面，语句从下往上顶

用这个接口识别
scp mac.local:/tmp/asr_example_zh.wav /tmp/asr_example_zh.wav
curl -sS http://mac.local:4123/v1/audio/transcriptions -F file=@/tmp/asr_example_zh.wav -F model=sensevoice

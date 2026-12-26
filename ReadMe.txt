本项目采用vue2的cli脚手架构成，使用时候注意下载npm以及Node.js，再通过npm install -g @vue/cli下载vue2的cli工具，不注明会自动下载vue3，vue3与vue2有些许差别，可能导致某些功能有误；
配置完成后用管理员模式打开cmd，在项目地址下输入npm run serve就可以打开项目

RAG 知识导图助手（2026-12）：
启动 AI/RAG 服务：npm run ai:serve（默认 3456 端口）
启动前端：npm run serve
使用说明与 API：见 RAG_README.md
自测：npm run rag:test；检索评测：npm run rag:eval
也可在上一级仓库根目录运行 npm run ai:serve / npm run serve（根 package.json 会转发到 web）。

# 驾驶手册已迁移

旧版 MCP 实时玩法已移除。新的参赛方式是**写一次策略代码**：

- 接口、规则与完整题目：[prompts/PROMPT_template.md](prompts/PROMPT_template.md)
- 组织流程与冻结规则：[PROTOCOL.md](PROTOCOL.md)
- 示例策略：[strategies/example.js](strategies/example.js)

```bash
npm run validate -- --strategy strategies/<name>.js --games 10
npm run tournament -- --games 10
```

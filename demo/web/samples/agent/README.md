# 医疗 Agent 三方结构化样例（合成数据）

这套数据对应 A/B/C 三方 PSI 医疗 Agent，不是单人健康记录：

| 文件 | 角色 | 行数 | 分析列 |
|---|---|---:|---|
| `med_A.csv` | A · 患者 / 可穿戴 | 500 | `age/sex/sleep_hours/steps/resting_hr/night_wakeups` |
| `med_B.csv` | B · 医院 / 电子病历 | 500 | `diagnosis_code/hemoglobin/tsh` |
| `med_C.csv` | C · AI 风险规则 | 500 | `risk_rule/risk_level/recommended_test/followup_days` |

同目录的 `med_A.txt / med_B.txt / med_C.txt` 是上述 A/B/C 三份 CSV 的纯 `tag` 列投影，供旧版 CLI 和“仅门限 PSI”流程使用；三份文件仍为 500 条并保留同一组 400 个共同标签。

每份 500 行 = 400 行三方共同的 `cohort=shared` + 100 行本方独有的 `cohort=local`：

- A/B/C 的 400 个共同 `tag` 完全一致，三方 PSI 交集应为 400；
- 每方独有的 100 个 `tag` 不会与其他方相交；
- 元素列选择 `tag`，分析字段选择医疗模板，勾选 `cohort=shared`。

合成队列模拟疲劳/睡眠/贫血/甲状腺/代谢多学科评估人群，包含失眠、睡眠呼吸暂停、缺铁性贫血、甲减、疲劳待查和 2 型糖尿病；风险规则由实际睡眠、心率、Hb、TSH 和诊断共同决定，不是按行号固定分段。

本轮 400 人共同队列的节点聚合预期：

- A：睡眠均值 `6.1 h`，睡眠 `<6h` 占 `42.5%`；日均步数 `4068.3`，`<4000` 占 `49.5%`；静息心率均值 `76.58 bpm`；
- B：Hb 均值 `129.84 g/L`，`<120` 占 `23.25%`；TSH 均值 `2.65 mIU/L`，`>4.2` 占 `14.25%`；
- C：高风险规则占 `64.5%`，随访平均 `23.0 天`。

重新生成（固定随机种子，不含真实患者数据）：

```bash
python3 demo/scripts/generate_agent_samples.py
```

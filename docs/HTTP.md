# HTTP 设备接入

在产品管理中创建数值属性 temperature 和布尔可写属性 fan。注册一台协议为 HTTP 的设备，例如 TEMP-02。密钥只在创建或重置时显示。下面的 PowerShell 示例仅模拟设备状态，请勿用它替真实设备确认执行。

## 本机示例

```powershell
$base = 'http://127.0.0.1:8787/api/ingest/TEMP-02'
$secret = Read-Host '输入设备密钥' -AsSecureString
$headers = @{ Authorization = 'Bearer ' + [Net.NetworkCredential]::new('', $secret).Password }
$secret.Dispose()
Invoke-RestMethod -Method Post -Uri "$base/telemetry" -Headers $headers -ContentType 'application/json' -Body '{"temperature":26.2,"fan":false}'
```

刷新总览或打开设备详情，检查温度。创建温度大于 30 的规则后，将温度改成 32 上报，检查告警。向这台测试设备下发 fan 为真的指令。在同一窗口执行以下代码，模拟设备读取并确认指令。

```powershell
$pending = Invoke-RestMethod -Headers $headers -Uri "$base/commands"
foreach ($cmd in $pending.commands) {
    if ($cmd.key -ne 'fan' -or $cmd.expiresAt -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { continue }
    $state = @{fan=$cmd.value} | ConvertTo-Json
    Invoke-RestMethod -Method Post -Uri "$base/telemetry" -Headers $headers -ContentType 'application/json' -Body $state
    $ack = @{id=$cmd.id;ok=$true;message='simulated'} | ConvertTo-Json
    Invoke-RestMethod -Method Post -Uri "$base/ack" -Headers $headers -ContentType 'application/json' -Body $ack
}
Remove-Variable headers,secret
```

## 协议约定

基址为 /api/ingest/{设备编号}，请求头使用 Authorization: Bearer 设备密钥。POST 使用 application/json，正文上限 32 KiB。所有时间戳为 Unix 毫秒。

| 方法 | 路径 | 约定 |
| --- | --- | --- |
| POST | /telemetry | 至少一个已定义属性，可部分上报。数值、布尔值不加引号。成功返回 ok、ts。 |
| GET | /commands | 返回 commands 数组。元素含 id、key、value、createdAt、expiresAt，先创建的在前。 |
| POST | /ack | 发送整数 id、布尔 ok、可选 message（至多 200 字符）。回执不自动覆盖读数。 |

错误响应含 error。400 表示格式或模型错误，401 表示密钥、协议或编号不匹配，409 表示无法接受该指令回执。
建议每隔数秒拉取一次待执行指令。设备应校时、按指令编号持久化去重、检查过期时间与安全条件，确认实际执行结果后再回执并主动上报状态。重复查询或断线重连可能收到相同指令。重复上报遥测会产生新历史记录。跨机传输需经加密通道。


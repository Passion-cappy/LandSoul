$ErrorActionPreference = 'Stop'
$workerUrl = Read-Host 'Worker HTTPS URL (without trailing slash)'
if ($workerUrl -notmatch '^https://[a-zA-Z0-9.-]+$') { throw 'Invalid Worker URL' }
$tokenInput = Read-Host 'Telegram token (hidden)' -AsSecureString
$secretInput = Read-Host 'TELEGRAM_WEBHOOK_SECRET from Cloudflare (hidden)' -AsSecureString
$tokenPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($tokenInput)
$secretPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secretInput)
try {
  $tokenValue = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPtr)
  $secretValue = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPtr)
  $payload = @{ url="$workerUrl/telegram/webhook"; secret_token=$secretValue; max_connections=1; allowed_updates=@('callback_query'); drop_pending_updates=$false } | ConvertTo-Json -Compress
  $result = Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$tokenValue/setWebhook" -ContentType 'application/json' -Body $payload
  if (!$result.ok) { throw 'Failed' }
  $info = Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$tokenValue/getWebhookInfo"
  if (!$info.ok -or $info.result.url -ne "$workerUrl/telegram/webhook" -or $info.result.max_connections -ne 1) { throw 'Failed' }
  Write-Output 'Webhook registered and checked. max_connections=1.'
} catch {
  Write-Output 'Webhook setup failed. Check token, secret and Worker URL. Details suppressed to protect secrets.'
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPtr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPtr)
  $tokenValue=$null; $secretValue=$null; $payload=$null; $result=$null; $info=$null
}

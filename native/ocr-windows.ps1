param([string]$ImageFile)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Wait-Operation($operation,$type) {
  $task=$asTask.MakeGenericMethod($type).Invoke($null,@($operation))
  $task.Wait()
  return $task.Result
}
$file=Wait-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImageFile)) ([Windows.Storage.StorageFile])
$stream=Wait-Operation ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder=Wait-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap=Wait-Operation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$lang=[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]::new('ru')
$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
if(!$engine) { $engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
if(!$engine) { throw 'Install Windows OCR language resources' }
$result=Wait-Operation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$words=@(foreach($line in $result.Lines) { foreach($word in $line.Words) {
  $r=$word.BoundingRect
  @{text=$word.Text;x=$r.X/$bitmap.PixelWidth;y=$r.Y/$bitmap.PixelHeight;w=$r.Width/$bitmap.PixelWidth;h=$r.Height/$bitmap.PixelHeight}
}})
ConvertTo-Json -InputObject $words -Compress

# Draws the app icons of the Klick mock-up app (PWA) into public/icons with System.Drawing (Windows).
# The icons are committed; run this again only to change them:  powershell -File scripts/make-icons.ps1
# Same mark as in public/icons/logo.svg (TAP-073): a K of two arms on a blue tile (#4668ec), in a box of 40 x 40.
Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot '..\public\icons'
New-Item -ItemType Directory -Force $out | Out-Null

function New-Icon([int]$size, [string]$file, [bool]$fullBleed) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(70, 104, 236))
  if ($fullBleed) {
    # Maskable and Apple icons: the platform cuts the shape, so the background fills the square and the mark is smaller.
    $g.FillRectangle($brush, 0, 0, $size, $size)
    $k = $size / 40 * 0.8
  } else {
    $d = [single]($size * 0.6)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc(0, 0, $d, $d, 180, 90); $path.AddArc($size - $d, 0, $d, $d, 270, 90)
    $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90); $path.AddArc(0, $size - $d, $d, $d, 90, 90); $path.CloseFigure()
    $g.FillPath($brush, $path)
    $k = $size / 40
  }
  $g.TranslateTransform([single]($size / 2 - 20 * $k), [single]($size / 2 - 20 * $k)); $g.ScaleTransform([single]$k, [single]$k)
  $white = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 5.4
  $yellow = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(237, 199, 91)), 5.4
  foreach ($pen in $white, $yellow) { $pen.StartCap = 'Round'; $pen.EndCap = 'Round' }
  $g.DrawLine($white, [single]13.6, [single]11.4, [single]13.6, [single]28.6)
  $g.DrawLine($white, [single]20.6, [single]18.6, [single]27.2, [single]11.8)
  $g.DrawLine($yellow, [single]20.6, [single]21.4, [single]27.2, [single]28.2)
  $bmp.Save((Join-Path $out $file), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}

New-Icon 192 'icon-192.png' $false
New-Icon 512 'icon-512.png' $false
New-Icon 512 'maskable-512.png' $true
New-Icon 180 'apple-touch-icon.png' $true
New-Icon 32 'favicon-32.png' $false
# favicon.ico: the 32 px PNG in an ICO container.
$png = [System.IO.File]::ReadAllBytes((Join-Path $out 'favicon-32.png'))
$ico = [byte[]](0,0,1,0,1,0, 32,32,0,0,1,0,32,0) + [BitConverter]::GetBytes([int]$png.Length) + [BitConverter]::GetBytes([int]22) + $png
[System.IO.File]::WriteAllBytes((Join-Path $out '..\favicon.ico'), [byte[]]$ico)
Get-ChildItem $out | ForEach-Object { '{0,8} {1}' -f $_.Length, $_.Name }

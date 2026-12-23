# Draws the app icons of the Klick mock-up app (PWA) into public/icons with System.Drawing (Windows).
# The icons are committed; run this again only to change them:  powershell -File scripts/make-icons.ps1
# Same mark as in public/icons/logo.svg (TAP-074): a green slip (#0b6a5b) with two notches and a K, in a box of 40 x 40.
Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot '..\public\icons'
New-Item -ItemType Directory -Force $out | Out-Null

function New-Icon([int]$size, [string]$file, [bool]$fullBleed) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(11, 106, 91))
  if ($fullBleed) {
    # Maskable and Apple icons: the platform cuts the shape, so the background fills the square and the mark is smaller.
    $g.FillRectangle($brush, 0, 0, $size, $size)
    $k = $size / 40 * 0.8
  } else {
    $u = $size / 40; $d = [single](18 * $u); $n = [single](7.2 * $u); $x = [single](10 * $u)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    # Corner, notch above, two corners, notch below, corner.
    $path.AddArc(0, 0, $d, $d, 180, 90); $path.AddArc($x, -$n / 2, $n, $n, 180, -180)
    $path.AddArc($size - $d, 0, $d, $d, 270, 90); $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90)
    $path.AddArc($x, $size - $n / 2, $n, $n, 0, -180); $path.AddArc(0, $size - $d, $d, $d, 90, 90); $path.CloseFigure()
    $g.FillPath($brush, $path)
    $k = $size / 40
  }
  $g.TranslateTransform([single]($size / 2 - 20 * $k), [single]($size / 2 - 20 * $k)); $g.ScaleTransform([single]$k, [single]$k)
  $white = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 5
  $coral = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 125, 94)), 5
  foreach ($pen in $white, $coral) { $pen.StartCap = 'Round'; $pen.EndCap = 'Round'; $pen.LineJoin = 'Round' }
  $g.DrawLine($white, [single]13.6, [single]11.8, [single]13.6, [single]28.2)
  $g.DrawLines($coral, [System.Drawing.PointF[]]@([System.Drawing.PointF]::new(28.4, 11.8), [System.Drawing.PointF]::new(21, 20), [System.Drawing.PointF]::new(28.4, 28.2)))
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

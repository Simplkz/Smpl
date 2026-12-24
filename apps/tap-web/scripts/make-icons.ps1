# Draws the app icons of the Klick mock-up app (PWA) into public/icons with System.Drawing (Windows).
# The icons are committed; run this again only to change them:  powershell -File scripts/make-icons.ps1
# Same mark as in public/icons/logo.svg (TAP-093): the K of the wordmark, near-black on lime (#dff532), in a box of 40 x 40.
Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot '..\public\icons'
New-Item -ItemType Directory -Force $out | Out-Null

function New-Icon([int]$size, [string]$file, [bool]$fullBleed) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(223, 245, 50))
  if ($fullBleed) {
    # Maskable and Apple icons: the platform cuts the shape, so the background fills the square and the mark is smaller.
    $g.FillRectangle($brush, 0, 0, $size, $size)
    $k = $size / 40 * 0.8
  } else {
    $d = [single](20 * $size / 40)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc(0, 0, $d, $d, 180, 90); $path.AddArc($size - $d, 0, $d, $d, 270, 90)
    $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90); $path.AddArc(0, $size - $d, $d, $d, 90, 90); $path.CloseFigure()
    $g.FillPath($brush, $path)
    $k = $size / 40
  }
  $g.TranslateTransform([single]($size / 2 - 20 * $k), [single]($size / 2 - 20 * $k)); $g.ScaleTransform([single]$k, [single]$k)
  $g.TranslateTransform([single]8.4, [single]4.8); $g.ScaleTransform([single]0.8, [single]0.8)
  $ink = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(13, 15, 14))
  foreach ($part in @(@(0,2, 7.8,2, 7.8,23.25, 0,23.25), @(15.96,12, 25.96,12, 18.31,23.25, 8.31,23.25), @(3,24.75, 10.8,24.75, 10.8,36, 3,36), @(11.31,24.75, 21.31,24.75, 28.96,36, 18.96,36))) {
    $points = [System.Drawing.PointF[]]@(for ($i = 0; $i -lt 8; $i += 2) { [System.Drawing.PointF]::new($part[$i], $part[$i + 1]) })
    $g.FillPolygon($ink, $points)
  }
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

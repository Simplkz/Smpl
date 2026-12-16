# Draws the app icons of the TAP B2B mock-up app (PWA) into public/icons with System.Drawing (Windows).
# The icons are committed; run this again only to change them:  powershell -File scripts/make-icons.ps1
# Same mark as the site logo (design v3): a cyan-blue-violet neon tile with a dark "T".
Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot '..\public\icons'
New-Item -ItemType Directory -Force $out | Out-Null

function New-Icon([int]$size, [string]$file, [bool]$fullBleed) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAliasGridFit'; $g.InterpolationMode = 'HighQualityBicubic'
  $g.Clear([System.Drawing.Color]::Transparent)
  $rect = New-Object System.Drawing.RectangleF 0, 0, $size, $size
  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, ([System.Drawing.Color]::FromArgb(45, 226, 208)), ([System.Drawing.Color]::FromArgb(169, 139, 255)), 45.0
  $blend = New-Object System.Drawing.Drawing2D.ColorBlend 3
  $blend.Colors = @([System.Drawing.Color]::FromArgb(45, 226, 208), [System.Drawing.Color]::FromArgb(90, 168, 255), [System.Drawing.Color]::FromArgb(169, 139, 255))
  $blend.Positions = @([single]0, [single]0.52, [single]1)
  $brush.InterpolationColors = $blend
  if ($fullBleed) {
    # Maskable and Apple icons: the platform cuts the shape, so the background fills the square.
    $g.FillRectangle($brush, $rect)
    $letter = 0.42
  } else {
    $r = $size * 0.22; $d = $r * 2
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc(0, 0, $d, $d, 180, 90); $path.AddArc($size - $d, 0, $d, $d, 270, 90)
    $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90); $path.AddArc(0, $size - $d, $d, $d, 90, 90); $path.CloseFigure()
    $g.FillPath($brush, $path)
    $letter = 0.56
  }
  $font = New-Object System.Drawing.Font 'Segoe UI', ([single]($size * $letter)), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
  $format = New-Object System.Drawing.StringFormat
  $format.Alignment = 'Center'; $format.LineAlignment = 'Center'
  $textRect = New-Object System.Drawing.RectangleF 0, ([single]($size * 0.02)), $size, $size
  $ink = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(4, 18, 26))
  $g.DrawString('T', $font, $ink, $textRect, $format)
  $bmp.Save((Join-Path $out $file), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}

New-Icon 192 'icon-192.png' $false
New-Icon 512 'icon-512.png' $false
New-Icon 512 'maskable-512.png' $true
New-Icon 180 'apple-touch-icon.png' $true
New-Icon 32 'favicon-32.png' $false
Get-ChildItem $out | ForEach-Object { '{0,8} {1}' -f $_.Length, $_.Name }

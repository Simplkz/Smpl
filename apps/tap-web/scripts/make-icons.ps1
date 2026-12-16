# Draws the app icons of the Offerme mock-up app (PWA) into public/icons with System.Drawing (Windows).
# The icons are committed; run this again only to change them:  powershell -File scripts/make-icons.ps1
# Same mark as the site logo (components/Logo.tsx, public/icons/logo.svg): a cyan-blue-violet tile with a dark
# open "O" and a dot flying out of its gap. The glyph is drawn in the logo's 40-unit grid.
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
    $glyph = 0.62
  } else {
    $r = $size * 0.22; $d = $r * 2
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc(0, 0, $d, $d, 180, 90); $path.AddArc($size - $d, 0, $d, $d, 270, 90)
    $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90); $path.AddArc(0, $size - $d, $d, $d, 90, 90); $path.CloseFigure()
    $g.FillPath($brush, $path)
    $glyph = 0.8
  }
  # Glyph: arc of a circle (centre 18,22, radius 9.5) from -20 deg clockwise over 310 deg, and a dot at 28.6,11.4.
  $k = $size / 40 * $glyph; $o = $size * (1 - $glyph) / 2
  $inkColor = [System.Drawing.Color]::FromArgb(5, 19, 28)
  $pen = New-Object System.Drawing.Pen $inkColor, ([single](4.8 * $k))
  $pen.StartCap = 'Round'; $pen.EndCap = 'Round'
  $g.DrawArc($pen, [single]($o + 8.5 * $k), [single]($o + 12.5 * $k), [single](19 * $k), [single](19 * $k), [single]-20, [single]310)
  $dot = New-Object System.Drawing.SolidBrush $inkColor
  $g.FillEllipse($dot, [single]($o + (28.6 - 3.6) * $k), [single]($o + (11.4 - 3.6) * $k), [single](7.2 * $k), [single](7.2 * $k))
  $bmp.Save((Join-Path $out $file), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
}

New-Icon 192 'icon-192.png' $false
New-Icon 512 'icon-512.png' $false
New-Icon 512 'maskable-512.png' $true
New-Icon 180 'apple-touch-icon.png' $true
New-Icon 32 'favicon-32.png' $false
Get-ChildItem $out | ForEach-Object { '{0,8} {1}' -f $_.Length, $_.Name }

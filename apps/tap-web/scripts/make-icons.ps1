# Draws the app icons of the Proffer mock-up app (PWA) into public/icons with System.Drawing (Windows).
# The icons are committed; run this again only to change them:  powershell -File scripts/make-icons.ps1
# Same mark as in public/icons/logo.svg (TAP-063): deep blue on a tile in the signal colour (#c9f55b).
Add-Type -AssemblyName System.Drawing
$out = Join-Path $PSScriptRoot '..\public\icons'
New-Item -ItemType Directory -Force $out | Out-Null

function New-Icon([int]$size, [string]$file, [bool]$fullBleed) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.TextRenderingHint = 'AntiAliasGridFit'; $g.InterpolationMode = 'HighQualityBicubic'
  $g.Clear([System.Drawing.Color]::Transparent)
  $rect = New-Object System.Drawing.RectangleF 0, 0, $size, $size
  $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(201, 245, 91))
  if ($fullBleed) {
    # Maskable and Apple icons: the platform cuts the shape, so the background fills the square.
    $g.FillRectangle($brush, $rect)
    $glyph = 0.5
  } else {
    $d = [single]($size * 0.65)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc(0, 0, $d, $d, 180, 90); $path.AddArc($size - $d, 0, $d, $d, 270, 90)
    $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90); $path.AddArc(0, $size - $d, $d, $d, 90, 90); $path.CloseFigure()
    $g.FillPath($brush, $path)
    $glyph = 0.65
  }
  # The mark: M, L, H, V, C and Z with absolute coordinates, in a box of 322 x 326 around (366, 285.3).
  $svg = [IO.File]::ReadAllText((Join-Path $out 'logo.svg'))
  $d = [regex]::Match($svg, ' d="([^"]+)"').Groups[1].Value
  $k = $size * $glyph / 326; $ox = $size / 2 - 366 * $k; $oy = $size / 2 - 285.3 * $k
  $shape = New-Object System.Drawing.Drawing2D.GraphicsPath
  $x = 0.0; $y = 0.0
  foreach ($part in [regex]::Matches($d, '([MLHVCZ])([^MLHVCZ]*)')) {
    $n = @([regex]::Matches($part.Groups[2].Value, '-?[\d.]+') | ForEach-Object { [double]::Parse($_.Value, [Globalization.CultureInfo]::InvariantCulture) })
    $px = $x; $py = $y
    switch ($part.Groups[1].Value) {
      'M' { $shape.StartFigure(); $x = $n[0]; $y = $n[1] }
      'L' { $x = $n[0]; $y = $n[1] }
      'H' { $x = $n[0] }
      'V' { $y = $n[0] }
      'C' { $x = $n[4]; $y = $n[5] }
      'Z' { $shape.CloseFigure() }
    }
    $p1 = New-Object System.Drawing.PointF ([single]($ox + $px * $k)), ([single]($oy + $py * $k))
    $p2 = New-Object System.Drawing.PointF ([single]($ox + $x * $k)), ([single]($oy + $y * $k))
    if ('L', 'H', 'V' -contains $part.Groups[1].Value) { $shape.AddLine($p1, $p2) }
    if ($part.Groups[1].Value -eq 'C') {
      $c1 = New-Object System.Drawing.PointF ([single]($ox + $n[0] * $k)), ([single]($oy + $n[1] * $k))
      $c2 = New-Object System.Drawing.PointF ([single]($ox + $n[2] * $k)), ([single]($oy + $n[3] * $k))
      $shape.AddBezier($p1, $c1, $c2, $p2)
    }
  }
  $g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(27, 35, 56))), $shape)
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

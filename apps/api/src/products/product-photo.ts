import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import sharp from 'sharp';

export const maxPhotoBytes = 5 * 1024 * 1024;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export async function normalizeProductPhoto(input?: Buffer) {
  if (!input?.length) throw new BadRequestException('Выберите фотографию.');
  if (input.length > maxPhotoBytes) throw new PayloadTooLargeException('Фотография должна занимать до 5 МБ.');

  const jpeg = input[0] === 0xff && input[1] === 0xd8 && input[2] === 0xff;
  const png = input.subarray(0, 8).equals(pngSignature);
  const webp = input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP';
  if (!jpeg && !png && !webp) throw new BadRequestException('Загрузите фотографию в JPEG, PNG или WebP.');

  try {
    const photo = sharp(input, { limitInputPixels: 16_000_000, failOn: 'warning' });
    const metadata = await photo.metadata();
    if (metadata.format !== (jpeg ? 'jpeg' : png ? 'png' : 'webp') || (metadata.pages ?? 1) > 1) {
      throw new Error('Unsupported image');
    }
    return await photo.autoOrient()
      .resize({ width: 1440, height: 1440, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer();
  } catch {
    throw new BadRequestException('Не удалось прочитать фото. Выберите статичное изображение размером до 16 мегапикселей.');
  }
}

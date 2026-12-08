import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

// 排除容易混淆字符（0/O/o/1/I/l）
const CAPTCHA_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CAPTCHA_LENGTH = 4;

const CHAR_COLORS = ['#163A2B', '#0F291E', '#8A6620', '#2E4F3E', '#3A4A42'];
const NOISE_COLORS = ['#B08938', '#95A59C', '#C7B894', '#7C8F84'];

export interface GeneratedSvgCaptcha {
  code: string;
  svg: string;
}

export function generateCaptchaSalt(): string {
  return randomBytes(16).toString('hex');
}

export function hashCaptchaCode(code: string, salt: string): string {
  const normalized = code.trim().toUpperCase();
  return createHash('sha256').update(`${salt}:${normalized}`, 'utf8').digest('hex');
}

export function verifyCaptchaHash(
  inputCode: string,
  salt: string,
  expectedHash: string,
): boolean {
  const actualHex = hashCaptchaCode(inputCode, salt);
  if (actualHex.length !== expectedHash.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(actualHex, 'utf8'), Buffer.from(expectedHash, 'utf8'));
}

/**
 * 自研纯 TypeScript SVG 图形验证码（Spec 01 §4.3 / DEC-12）：
 * 零 C++/Cairo/Canvas 原生依赖，含干扰曲线、噪点与旋转字形。
 */
export function generateSvgCaptcha(length: number = CAPTCHA_LENGTH): GeneratedSvgCaptcha {
  const width = 136;
  const height = 44;
  let code = '';

  for (let i = 0; i < length; i += 1) {
    const idx = randomInt(0, CAPTCHA_ALPHABET.length);
    code += CAPTCHA_ALPHABET[idx] ?? 'A';
  }

  const lines: string[] = [];
  for (let i = 0; i < 5; i += 1) {
    const x1 = randomInt(0, 25);
    const y1 = randomInt(4, height - 4);
    const cx1 = randomInt(30, width - 30);
    const cy1 = randomInt(0, height);
    const x2 = randomInt(width - 25, width);
    const y2 = randomInt(4, height - 4);
    const color = NOISE_COLORS[randomInt(0, NOISE_COLORS.length)] ?? '#B08938';
    const opacity = (randomInt(35, 65) / 100).toFixed(2);
    lines.push(
      `<path d="M ${x1} ${y1} Q ${cx1} ${cy1} ${x2} ${y2}" fill="none" stroke="${color}" stroke-width="1.3" stroke-opacity="${opacity}" />`,
    );
  }

  const dots: string[] = [];
  for (let i = 0; i < 20; i += 1) {
    const cx = randomInt(4, width - 4);
    const cy = randomInt(4, height - 4);
    const r = (randomInt(8, 17) / 10).toFixed(1);
    const color = NOISE_COLORS[randomInt(0, NOISE_COLORS.length)] ?? '#95A59C';
    const opacity = (randomInt(35, 75) / 100).toFixed(2);
    dots.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" fill-opacity="${opacity}" />`);
  }

  const charElements: string[] = [];
  const stepX = Math.floor((width - 24) / length);
  for (let i = 0; i < length; i += 1) {
    const ch = code[i] ?? 'A';
    const x = 18 + i * stepX + randomInt(-2, 4);
    const y = 30 + randomInt(-4, 4);
    const rotate = randomInt(-18, 19);
    const fontSize = randomInt(22, 27);
    const color = CHAR_COLORS[randomInt(0, CHAR_COLORS.length)] ?? '#163A2B';
    charElements.push(
      `<text x="${x}" y="${y}" fill="${color}" font-family="Georgia, 'Times New Roman', serif" font-size="${fontSize}" font-weight="700" transform="rotate(${rotate} ${x} ${y})">${ch}</text>`,
    );
  }

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="图形验证码">`,
    `<rect width="${width}" height="${height}" rx="6" fill="#F7F5F0" stroke="#E5E0D5" stroke-width="1" />`,
    ...dots,
    ...lines,
    ...charElements,
    '</svg>',
  ].join('');

  return { code, svg };
}

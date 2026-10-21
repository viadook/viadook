import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Файлы для фейковых камеры и микрофона Chrome (`--use-file-for-fake-*`).
 * Встроенное фейковое устройство Chrome (`fake_device_0`) на этой машине само отдаёт `ended`,
 * как только в странице появляется WebRTC-соединение; камера из файла стабильна.
 * Файлы маленькие и создаются один раз во временной папке.
 */
const WIDTH = 160;
const HEIGHT = 120;
const FRAMES = 15;

function writeVideo(file: string) {
  const chunks: Buffer[] = [Buffer.from(`YUV4MPEG2 W${WIDTH} H${HEIGHT} F15:1 Ip A1:1 C420jpeg\n`)];
  for (let frame = 0; frame < FRAMES; frame += 1) {
    const y = Buffer.alloc(WIDTH * HEIGHT);
    for (let row = 0; row < HEIGHT; row += 1) {
      for (let col = 0; col < WIDTH; col += 1) y[row * WIDTH + col] = (col * 255) / WIDTH + frame * 12;
    }
    const chroma = (WIDTH * HEIGHT) / 4;
    chunks.push(Buffer.from("FRAME\n"), y, Buffer.alloc(chroma, 110 + frame * 3), Buffer.alloc(chroma, 128));
  }
  fs.writeFileSync(file, Buffer.concat(chunks));
}

/**
 * Похожий на речь звук без повторов: шум со слоговой огибающей. Chrome крутит файл по кругу, поэтому он
 * длинный: совмещение записей по звуку (RECORDING_AND_SYNC.md) не должно путать соседние повторы.
 */
function writeAudio(file: string) {
  const rate = 48_000;
  const seconds = 40;
  const samples = rate * seconds;
  const data = Buffer.alloc(samples * 2);
  let seed = 12345;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x1_0000_0000;
  };
  let low = 0;
  let i = 0;
  while (i < samples) {
    const syllable = Math.floor(rate * (0.08 + random() * 0.17));
    const gap = Math.floor(rate * (random() < 0.3 ? 0.25 + random() * 0.4 : 0.02 + random() * 0.05));
    const pitch = 90 + random() * 160;
    for (let k = 0; k < syllable && i < samples; k += 1, i += 1) {
      const envelope = Math.sin((Math.PI * k) / syllable) ** 2;
      low += 0.15 * (random() * 2 - 1 - low);
      const voiced =
        Math.sin((2 * Math.PI * pitch * k) / rate) + 0.5 * Math.sin((4 * Math.PI * pitch * k) / rate);
      data.writeInt16LE(Math.round(envelope * (2200 * voiced + 9000 * low)), i * 2);
    }
    i += gap;
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
}

/** Аргументы Chrome для фейковых устройств и автоматического согласия на доступ. */
export function fakeMediaArgs(): string[] {
  const dir = path.join(os.tmpdir(), "ux-e2e-fake-media");
  fs.mkdirSync(dir, { recursive: true });
  const video = path.join(dir, "video.y4m");
  const audio = path.join(dir, "audio-speech-like.wav");
  if (!fs.existsSync(video)) writeVideo(video);
  if (!fs.existsSync(audio)) writeAudio(audio);
  return [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    `--use-file-for-fake-video-capture=${video}`,
    `--use-file-for-fake-audio-capture=${audio}`,
  ];
}

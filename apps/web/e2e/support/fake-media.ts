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

function writeAudio(file: string) {
  const rate = 48_000;
  const samples = rate * 2;
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1)
    data.writeInt16LE(Math.round(3000 * Math.sin((2 * Math.PI * 440 * i) / rate)), i * 2);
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
  const audio = path.join(dir, "audio.wav");
  if (!fs.existsSync(video)) writeVideo(video);
  if (!fs.existsSync(audio)) writeAudio(audio);
  return [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    `--use-file-for-fake-video-capture=${video}`,
    `--use-file-for-fake-audio-capture=${audio}`,
  ];
}

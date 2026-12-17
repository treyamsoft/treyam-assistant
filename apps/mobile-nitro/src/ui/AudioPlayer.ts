import { AudioPlayer, type AudioPlayerStatus } from "app-treyamuikit";

export type { AudioPlayerStatus };

export function createAudioPlayer(): AudioPlayer {
  return new AudioPlayer();
}

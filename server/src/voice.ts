import type { AudioPlayer, VoiceConnection } from '@discordjs/voice';
import type { StageChannel, VoiceChannel } from 'discord.js';
import { log } from './log.js';

type JoinableChannel = VoiceChannel | StageChannel;

/**
 * Joins a voice channel, plays one audio file, then leaves.
 * Only one clip can play at a time; starting another stops the previous one.
 * @discordjs/voice is imported lazily so the dashboard/tests do not load voice codecs at startup.
 */
export class VoiceClipPlayer {
  private connection: VoiceConnection | null = null;
  private player: AudioPlayer | null = null;
  private generation = 0;

  isPlaying(): boolean {
    return this.player !== null;
  }

  stop(): void {
    this.generation++;
    const player = this.player;
    const connection = this.connection;
    this.player = null;
    this.connection = null;
    try {
      player?.stop(true);
    } catch {
      /* ignore */
    }
    try {
      connection?.destroy();
    } catch {
      /* ignore */
    }
  }

  /** Resolves once audio playback has actually started; playback continues in the background. */
  async play(channel: JoinableChannel, audioPath: string): Promise<void> {
    this.stop();
    const gen = ++this.generation;
    const voice = await import('@discordjs/voice');
    if (gen !== this.generation) return;

    const connection = voice.joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
    });
    this.connection = connection;

    try {
      await voice.entersState(connection, voice.VoiceConnectionStatus.Ready, 15_000);
    } catch (err) {
      log.warn('voice connection did not become ready', { error: err, channelId: channel.id });
      if (this.connection === connection) this.connection = null;
      try {
        connection.destroy();
      } catch {
        /* ignore */
      }
      throw new Error('could not connect to the voice channel');
    }

    if (gen !== this.generation) {
      try {
        connection.destroy();
      } catch {
        /* ignore */
      }
      return;
    }

    const player = voice.createAudioPlayer({
      behaviors: { noSubscriber: voice.NoSubscriberBehavior.Pause },
    });
    this.player = player;

    let timeout: NodeJS.Timeout | null = null;
    let cleaned = false;
    const cleanup = (reason: string): void => {
      if (cleaned) return;
      cleaned = true;
      if (timeout) clearTimeout(timeout);
      if (this.player === player) this.player = null;
      if (this.connection === connection) this.connection = null;
      try {
        player.stop(true);
      } catch {
        /* ignore */
      }
      try {
        connection.destroy();
      } catch {
        /* ignore */
      }
      log.debug('voice clip stopped', { reason, channelId: channel.id });
    };

    player.on(voice.AudioPlayerStatus.Idle, () => cleanup('finished'));
    player.on('error', (err) => {
      log.warn('voice audio player error', { error: err, channelId: channel.id });
      cleanup('error');
    });
    connection.on(voice.VoiceConnectionStatus.Disconnected, () => cleanup('disconnected'));
    connection.subscribe(player);

    try {
      const resource = voice.createAudioResource(audioPath, { inputType: voice.StreamType.Arbitrary });
      player.play(resource);
      await voice.entersState(player, voice.AudioPlayerStatus.Playing, 10_000);
    } catch (err) {
      log.warn('voice audio did not start', { error: err, channelId: channel.id });
      cleanup('start-failed');
      throw new Error('could not start audio playback');
    }

    // Safety net in case the player never reports Idle.
    if (!cleaned) {
      timeout = setTimeout(() => cleanup('timeout'), 5 * 60_000);
      timeout.unref?.();
    }

    if (gen !== this.generation) cleanup('superseded');
  }
}

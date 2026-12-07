/**
 * Direct native TCP transport for mtcute on Android (with WebSocket fallback).
 *
 * React Native's built-in `WebSocket` Base64-encodes every frame across the
 * bridge and routes through `web.telegram.org/apiws`. Using native TCP sockets
 * via `NativeIge` connects straight to Telegram's DC IPv4 on port 443 with
 * zero Base64 overhead — the same transport native Telegram clients use.
 * Falls back to `wss://*.web.telegram.org/apiws` in Expo Go or if TCP fails.
 */
import { ConnectionClosedError, connectWs } from '@fuman/net';
import { IntermediatePacketCodec, ObfuscatedPacketCodec } from '@mtcute/core';
import { NativeIge } from '../../../modules/native-ige';

const SUBDOMAINS: Record<number, string> = {
  1: 'pluto',
  2: 'venus',
  3: 'aurora',
  4: 'vesta',
  5: 'flora',
};

const DC_IPV4: Record<number, string> = {
  1: '149.154.175.53',
  2: '149.154.167.51',
  3: '149.154.175.100',
  4: '149.154.167.91',
  5: '91.108.56.130',
};

interface DcInfo {
  readonly id: number;
  readonly ipAddress?: string;
  readonly port?: number;
  readonly testMode?: boolean;
}

class NativeTcpConnection {
  private closed = false;

  constructor(
    private readonly id: number,
    readonly remoteAddress: string,
  ) {}

  async read(into: Uint8Array): Promise<number> {
    if (this.closed) throw new ConnectionClosedError();
    try {
      const chunk = await NativeIge!.tcpRead(this.id, into.length);
      into.set(chunk);
      return chunk.byteLength;
    } catch (err) {
      this.close();
      throw err instanceof ConnectionClosedError ? err : new ConnectionClosedError();
    }
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (this.closed) throw new ConnectionClosedError();
    if (bytes.byteLength === 0) return;
    try {
      await NativeIge!.tcpWrite(this.id, bytes);
    } catch (err) {
      this.close();
      throw err instanceof ConnectionClosedError ? err : new ConnectionClosedError();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    NativeIge?.tcpClose(this.id);
  }
}

export class RnWebSocketTransport {
  constructor(
    private readonly implementation: typeof WebSocket = WebSocket,
    private readonly baseDomain = 'web.telegram.org',
  ) {}

  async connect(dc: DcInfo, abortSignal?: AbortSignal): Promise<unknown> {
    if (NativeIge && !dc.testMode) {
      const host =
        dc.ipAddress && !dc.ipAddress.includes(':') ? dc.ipAddress : DC_IPV4[dc.id];
      const port = dc.port && dc.port > 0 ? dc.port : 443;
      if (host) {
        try {
          const id = await NativeIge.tcpConnect(host, port, 8000);
          if (abortSignal?.aborted) {
            NativeIge.tcpClose(id);
            throw new ConnectionClosedError();
          }
          const conn = new NativeTcpConnection(id, `${host}:${port}`);
          abortSignal?.addEventListener('abort', () => conn.close(), { once: true });
          return conn;
        } catch {
          if (abortSignal?.aborted) throw new ConnectionClosedError();
          // Fall back to WebSocket if direct TCP is blocked by the network.
        }
      }
    }

    const subdomain = SUBDOMAINS[dc.id] ?? 'pluto';
    const url = `wss://${subdomain}.${this.baseDomain}/apiws${dc.testMode ? '_test' : ''}`;
    return connectWs(
      { url, implementation: this.implementation, protocols: 'binary' },
      abortSignal,
    );
  }

  packetCodec(): ObfuscatedPacketCodec {
    return new ObfuscatedPacketCodec(new IntermediatePacketCodec());
  }
}

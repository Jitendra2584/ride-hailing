import { Logger } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import { Socket } from 'socket.io';

export interface SocketUser {
  userId: string;
  role: 'DRIVER' | 'RIDER';
  region: string;
  exp: number;
}

export interface AuthenticatedSocket extends Socket {
  data: SocketUser & { tokenExpTimer?: NodeJS.Timeout };
}

const logger = new Logger('SocketAuth');

export function createSocketAuthMiddleware(jwtSecret: string, tokenRefreshWarnSec: number) {
  const isDev = process.env.NODE_ENV === 'development';

  return (socket: Socket, next: (err?: Error) => void) => {
    const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.replace('Bearer ', '');

    if (!token) {
      logger.warn({ socketId: socket.id, ip: socket.handshake.address }, 'Connection rejected: no token');
      return next(new Error('AUTH_REQUIRED'));
    }

    try {
      let payload: { sub?: string; userId?: string; role: string; region: string; exp: number };

      if (isDev) {
        // In dev mode, decode token without signature verification
        const parts = token.split('.');
        if (parts.length !== 3) return next(new Error('INVALID_TOKEN'));
        payload = JSON.parse(Buffer.from(parts[1], 'base64').toString());
      } else {
        payload = jwt.verify(token, jwtSecret) as typeof payload;
      }

      const userId = payload.sub || payload.userId;

      if (!userId || !payload.role || !payload.region) {
        return next(new Error('INVALID_TOKEN_PAYLOAD'));
      }

      const authSocket = socket as AuthenticatedSocket;
      authSocket.data = {
        userId,
        role: payload.role as 'DRIVER' | 'RIDER',
        region: payload.region,
        exp: payload.exp,
      };

      // Schedule TOKEN_EXPIRING warning
      const expiresInMs = (payload.exp * 1000) - Date.now();
      const warnAtMs = expiresInMs - (tokenRefreshWarnSec * 1000);

      if (warnAtMs > 0) {
        authSocket.data.tokenExpTimer = setTimeout(() => {
          authSocket.emit('TOKEN_EXPIRING', { expiresInSec: tokenRefreshWarnSec });

          // Disconnect if no RE_AUTH within tokenRefreshWarnSec
          const disconnectTimer = setTimeout(() => {
            logger.warn({ userId, socketId: socket.id }, 'Token expired, no RE_AUTH received — disconnecting');
            authSocket.disconnect(true);
          }, tokenRefreshWarnSec * 1000);

          // Allow RE_AUTH to cancel disconnect
          authSocket.once('RE_AUTH', (data: { token: string }) => {
            clearTimeout(disconnectTimer);
            try {
              const newPayload = jwt.verify(data.token, jwtSecret) as any;
              authSocket.data.exp = newPayload.exp;
              // Reschedule next warning
              scheduleTokenWarning(authSocket, jwtSecret, tokenRefreshWarnSec);
              authSocket.emit('RE_AUTH_SUCCESS');
            } catch {
              logger.warn({ userId, socketId: socket.id }, 'RE_AUTH failed — invalid token');
              authSocket.emit('RE_AUTH_FAILED');
              authSocket.disconnect(true);
            }
          });
        }, warnAtMs);
      }

      next();
    } catch (e) {
      logger.warn({ socketId: socket.id, err: (e as Error).message }, 'Connection rejected: invalid token');
      next(new Error('INVALID_TOKEN'));
    }
  };
}

function scheduleTokenWarning(socket: AuthenticatedSocket, jwtSecret: string, tokenRefreshWarnSec: number) {
  if (socket.data.tokenExpTimer) clearTimeout(socket.data.tokenExpTimer);

  const expiresInMs = (socket.data.exp * 1000) - Date.now();
  const warnAtMs = expiresInMs - (tokenRefreshWarnSec * 1000);

  if (warnAtMs > 0) {
    socket.data.tokenExpTimer = setTimeout(() => {
      socket.emit('TOKEN_EXPIRING', { expiresInSec: tokenRefreshWarnSec });
      const disconnectTimer = setTimeout(() => socket.disconnect(true), tokenRefreshWarnSec * 1000);
      socket.once('RE_AUTH', (data: { token: string }) => {
        clearTimeout(disconnectTimer);
        try {
          const p = jwt.verify(data.token, jwtSecret) as any;
          socket.data.exp = p.exp;
          scheduleTokenWarning(socket, jwtSecret, tokenRefreshWarnSec);
          socket.emit('RE_AUTH_SUCCESS');
        } catch {
          socket.disconnect(true);
        }
      });
    }, warnAtMs);
  }
}

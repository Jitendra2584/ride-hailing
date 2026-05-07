import { Injectable, NestMiddleware, UnauthorizedException } from '@nestjs/common';

@Injectable()
export class AuthMiddleware implements NestMiddleware {
  use(req: any, _res: any, next: () => void) {
    // Gateway terminates JWT and forwards X-User-Id
    const userId = req.headers['x-user-id'];
    if (!userId) {
      throw new UnauthorizedException('Missing X-User-Id header');
    }
    req.userId = userId;
    next();
  }
}

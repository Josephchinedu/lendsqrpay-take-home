import type { AuthenticatedUser } from '../modules/auth/auth.types';

declare global {
  namespace Express {
    interface Request {
      id: string;
      rawBody?: string;
      user?: AuthenticatedUser;
      validated?: Partial<Record<'body' | 'query' | 'params', unknown>>;
    }
  }
}

export {};

// The redirect from / to /app. See _lib/app.ts.
import { handle } from './_lib/handler.ts';

export const onRequest = handle;

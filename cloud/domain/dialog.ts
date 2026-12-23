// Standalone qz-dialog entrypoint (verify_jwt = false). Never replace qz-ledger.
import {dialogHandler} from './dialog.mjs';

const env = (name: string) => Deno.env.get(name);
const serviceKey = JSON.parse(env('SUPABASE_SECRET_KEYS') || '{}').default
  || env('SUPABASE_SERVICE_ROLE_KEY');

Deno.serve(dialogHandler({origin: env('SUPABASE_URL'), serviceKey}));

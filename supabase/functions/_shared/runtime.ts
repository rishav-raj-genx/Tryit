import { initPhoton } from '@cf-wasm/photon/others';
import { createMediaBackend, type MediaConfiguration } from './media-backend.ts';
import { createMediaHandler, type MediaRoute } from './media-handler.ts';
declare const Deno: { readonly env: { readonly get: (key: string) => string | undefined }; readonly readFile: (url: URL) => Promise<Uint8Array>; readonly serve: (handler: (request: Request) => Promise<Response>) => void };
export async function serveMedia(route: MediaRoute): Promise<void> {
 const required = (key: string): string => { const value = Deno.env.get(key); if (!value) throw new Error(`Missing media configuration: ${key}`); return value; };
 const config: MediaConfiguration = { restUrl: required('MEDIA_REST_URL'), storageUrl: required('MEDIA_STORAGE_URL'), storagePublicUrl: required('MEDIA_STORAGE_PUBLIC_URL'), serviceKey: (Deno.env.get('TRYIT_SERVICE_KEY') || required('SUPABASE_SERVICE_ROLE_KEY')), allowedOrigin: required('MEDIA_ALLOWED_ORIGIN') };
 if (new URL(config.allowedOrigin).origin !== config.allowedOrigin) throw new Error('Use one exact application origin.');
 if (route === 'process-image') await initPhoton({ module_or_path: await Deno.readFile(new URL('./vendor/photon/lib/photon_rs_bg.wasm', import.meta.url)) });
 Deno.serve(createMediaHandler(route, createMediaBackend(config), config));
}

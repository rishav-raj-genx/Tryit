export type { ScreenshotInput, ScreenshotReservation, ScreenshotVariant } from '../../../supabase/functions/_shared/media-contracts';
export interface ProjectScreenshot {
 readonly imageId: string;
 readonly projectId: string;
 readonly position: 1 | 2 | 3;
 readonly alt: string;
 readonly displayWidth: number;
 readonly displayHeight: number;
 readonly thumbnailWidth: number;
 readonly thumbnailHeight: number;
}

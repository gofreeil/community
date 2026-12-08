// See https://svelte.dev/docs/kit/types#app.d.ts
import type { DefaultSession } from '@auth/sveltekit';

declare global {
    namespace App {
        interface Error {
            message: string;
            // מזהה תקלה קצר שמוצג למשתמש בדף השגיאה וגם נרשם בלוג — לשיוך תלונה מול הסטאק
            ref?: string;
            // תקלת ניווט חולפת (chunk ישן אחרי דיפלוי / ניתוק רשת): +error.svelte טוען את
            // היעד מחדש מהשרת במקום להציג "אופס" — ראו hooks.client.ts
            recover?: 'reload';
        }
        interface Locals {
            auth: () => Promise<import('@auth/sveltekit').Session | null>;
            /** התפקיד האמיתי והמזהה של מנהל/ת בזמן החלפת תצוגה (viewAs) */
            viewAsReal?: string;
            viewAsId?: string;
        }
        interface PageData {
            session?: import('@auth/sveltekit').Session | null;
        }
        // interface PageState {}
        // interface Platform {}
    }
}

// הרחב את טיפוסי Auth.js לכלול שדות מותאמים
declare module '@auth/core/types' {
    interface Session {
        user: {
            id: string;
            provider?: string;
            strapiJwt?: string;
            role?: 'user' | 'neighborhood_admin' | 'super_admin';
            neighborhood?: string;
            banned?: boolean;
        } & DefaultSession['user'];
    }
}

declare module '@auth/core/jwt' {
    interface JWT {
        dbUserId?: string;
        provider?: string;
        strapiJwt?: string;
        role?: 'user' | 'neighborhood_admin' | 'super_admin';
        neighborhood?: string;
        banned?: boolean;
    }
}

export {};

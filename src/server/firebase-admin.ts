import { getApps, initializeApp, cert, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

function getPrivateKey() {
  const raw = process.env.FIREBASE_PRIVATE_KEY?.trim();
  if (!raw) return undefined;
  // En paneles como Vercel es común pegar la clave con comillas alrededor.
  const unquoted =
    (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))
      ? raw.slice(1, -1)
      : raw;
  return unquoted.replace(/\\n/g, '\n');
}

function buildFirebaseAdminOptions() {
  const projectId = (process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID)?.trim();
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = getPrivateKey();

  if (projectId && clientEmail && privateKey) {
    return {
      credential: cert({
        projectId,
        clientEmail,
        privateKey,
      }),
    };
  }

  if (!process.env.FIRESTORE_EMULATOR_HOST && process.env.NODE_ENV === 'production') {
    console.error(
      'Firebase Admin sin credenciales de servicio: define FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL y FIREBASE_PRIVATE_KEY en Vercel.'
    );
  }

  return {
    credential: applicationDefault(),
    projectId,
  };
}

const app = getApps().length ? getApps()[0] : initializeApp(buildFirebaseAdminOptions());

export const adminAuth = getAuth(app);
export const adminDb = getFirestore(app);

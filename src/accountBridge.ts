import {
  createUserWithEmailAndPassword,
  deleteUser,
  EmailAuthProvider,
  linkWithPhoneNumber,
  linkWithPopup,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  RecaptchaVerifier,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPhoneNumber,
  signInWithPopup,
  signOut,
  updateProfile,
  type ConfirmationResult,
  type User,
} from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import {
  auth,
  db,
  FIREBASE_PROJECT_ID,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from "./firebase";

export interface AccountSnapshot {
  authReady: boolean;
  uid: string | null;
  displayName: string;
  email: string;
  emailVerified: boolean;
  googleVerified: boolean;
  googleEmail: string;
  phoneNumber: string;
  otpEnabled: boolean;
  isFullyVerified: boolean;
  providers: string[];
  projectId: string;
}

let currentSnapshot: AccountSnapshot = {
  authReady: false,
  uid: null,
  displayName: "",
  email: "",
  emailVerified: false,
  googleVerified: false,
  googleEmail: "",
  phoneNumber: "",
  otpEnabled: false,
  isFullyVerified: false,
  providers: [],
  projectId: FIREBASE_PROJECT_ID,
};

let recaptchaVerifier: RecaptchaVerifier | null = null;
let pendingPhoneConfirmation: ConfirmationResult | null = null;
let pendingPhoneMode: "signin" | "link" = "signin";

function buildSnapshot(user: User | null, ready: boolean): AccountSnapshot {
  if (!user) {
    return {
      authReady: ready,
      uid: null,
      displayName: "",
      email: "",
      emailVerified: false,
      googleVerified: false,
      googleEmail: "",
      phoneNumber: "",
      otpEnabled: false,
      isFullyVerified: false,
      providers: [],
      projectId: FIREBASE_PROJECT_ID,
    };
  }
  const providers = user.providerData.map((p) => p.providerId).filter(Boolean);
  const googleInfo = user.providerData.find((p) => p.providerId === "google.com");
  const phoneInfo = user.providerData.find((p) => p.providerId === "phone");
  const googleVerified = Boolean(googleInfo);
  const otpEnabled = Boolean(phoneInfo || user.phoneNumber);
  const isFullyVerified = Boolean(user.emailVerified || googleVerified || otpEnabled);
  return {
    authReady: ready,
    uid: user.uid,
    displayName: (user.displayName || user.email || user.phoneNumber || "Spirit Member").slice(0, 120),
    email: (user.email || googleInfo?.email || "").slice(0, 254),
    emailVerified: Boolean(user.emailVerified || googleVerified),
    googleVerified,
    googleEmail: (googleInfo?.email || "").slice(0, 254),
    phoneNumber: (user.phoneNumber || phoneInfo?.phoneNumber || "").slice(0, 32),
    otpEnabled,
    isFullyVerified,
    providers,
    projectId: FIREBASE_PROJECT_ID,
  };
}

function emitAccountChange() {
  window.dispatchEvent(
    new CustomEvent<AccountSnapshot>("spirit-auth-changed", {
      detail: currentSnapshot,
    })
  );
}

function getPreferredLang(): "en" | "es" {
  try {
    return document.documentElement.lang === "es" ? "es" : "en";
  } catch {
    return "en";
  }
}

async function syncUserProfileToFirestore(user: User): Promise<void> {
  const snap = buildSnapshot(user, true);
  if (!snap.isFullyVerified) return;

  const userRef = doc(db, "users", user.uid);
  const path = `users/${user.uid}`;

  let existingSnap;
  try {
    existingSnap = await getDoc(userRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }

  const providers = snap.providers;
  const authMethod =
    providers.length > 1
      ? "hybrid"
      : providers.includes("google.com")
      ? "google"
      : providers.includes("phone")
      ? "phone"
      : "password";

  const payload = {
    displayName: snap.displayName || "Spirit Member",
    email: snap.email,
    emailVerified: snap.emailVerified,
    googleVerified: snap.googleVerified,
    googleEmail: snap.googleEmail,
    phoneNumber: snap.phoneNumber,
    otpEnabled: snap.otpEnabled,
    authMethod,
    preferredLang: getPreferredLang(),
    updatedAt: serverTimestamp(),
  };

  if (!existingSnap.exists()) {
    try {
      await setDoc(userRef, {
        uid: user.uid,
        ...payload,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  } else {
    try {
      await updateDoc(userRef, payload);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  }
}

function ensureRecaptcha(containerId: string): RecaptchaVerifier {
  if (recaptchaVerifier) {
    try {
      recaptchaVerifier.clear();
    } catch {
      // ignore stale verifier
    }
    recaptchaVerifier = null;
  }
  recaptchaVerifier = new RecaptchaVerifier(auth, containerId, {
    size: "invisible",
  });
  return recaptchaVerifier;
}

onAuthStateChanged(auth, async (user) => {
  currentSnapshot = buildSnapshot(user, true);
  emitAccountChange();
  if (user && currentSnapshot.isFullyVerified) {
    try {
      await syncUserProfileToFirestore(user);
    } catch {
      // structured error logged by handleFirestoreError
    }
  }
});

const spiritAuth = {
  getState(): AccountSnapshot {
    return currentSnapshot;
  },

  async registerWithPassword(name: string, email: string, password: string): Promise<AccountSnapshot> {
    const cleanName = name.trim().slice(0, 120);
    const cleanEmail = email.trim().slice(0, 254);
    const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
    if (cleanName) {
      await updateProfile(cred.user, { displayName: cleanName });
    }
    try {
      await sendEmailVerification(cred.user);
    } catch {
      // email verification send may fail if rate-limited; user can still verify via Google ID or resend
    }
    currentSnapshot = buildSnapshot(auth.currentUser, true);
    emitAccountChange();
    return currentSnapshot;
  },

  async loginWithPassword(email: string, password: string): Promise<AccountSnapshot> {
    const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
    currentSnapshot = buildSnapshot(cred.user, true);
    emitAccountChange();
    if (currentSnapshot.isFullyVerified) {
      await syncUserProfileToFirestore(cred.user);
    }
    return currentSnapshot;
  },

  async sendResetPassword(email: string): Promise<void> {
    await sendPasswordResetEmail(auth, email.trim());
  },

  async signInOrRegisterWithGoogle(): Promise<AccountSnapshot> {
    const cred = await signInWithPopup(auth, googleProvider);
    currentSnapshot = buildSnapshot(cred.user, true);
    emitAccountChange();
    await syncUserProfileToFirestore(cred.user);
    return currentSnapshot;
  },

  async verifyAndLinkGoogleId(): Promise<AccountSnapshot> {
    const user = auth.currentUser;
    if (!user) {
      return this.signInOrRegisterWithGoogle();
    }
    const cred = await linkWithPopup(user, googleProvider);
    currentSnapshot = buildSnapshot(cred.user, true);
    emitAccountChange();
    await syncUserProfileToFirestore(cred.user);
    return currentSnapshot;
  },

  async resendVerificationEmail(): Promise<void> {
    const user = auth.currentUser;
    if (!user) throw new Error("No active session.");
    await sendEmailVerification(user);
  },

  async refreshUser(): Promise<AccountSnapshot> {
    const user = auth.currentUser;
    if (!user) return currentSnapshot;
    await user.reload();
    currentSnapshot = buildSnapshot(auth.currentUser, true);
    emitAccountChange();
    if (auth.currentUser && currentSnapshot.isFullyVerified) {
      await syncUserProfileToFirestore(auth.currentUser);
    }
    return currentSnapshot;
  },

  async sendPhoneOtp(
    phoneNumber: string,
    mode: "signin" | "link",
    containerId: string
  ): Promise<void> {
    const cleanPhone = phoneNumber.trim();
    const verifier = ensureRecaptcha(containerId);
    pendingPhoneMode = mode;
    if (mode === "link" && auth.currentUser) {
      pendingPhoneConfirmation = await linkWithPhoneNumber(
        auth.currentUser,
        cleanPhone,
        verifier
      );
    } else {
      pendingPhoneConfirmation = await signInWithPhoneNumber(
        auth,
        cleanPhone,
        verifier
      );
    }
  },

  async confirmPhoneOtp(otpCode: string): Promise<AccountSnapshot> {
    if (!pendingPhoneConfirmation) {
      throw new Error("Please request an OTP code first.");
    }
    const cred = await pendingPhoneConfirmation.confirm(otpCode.trim());
    pendingPhoneConfirmation = null;
    if (recaptchaVerifier) {
      try {
        recaptchaVerifier.clear();
      } catch {
        // ignore
      }
      recaptchaVerifier = null;
    }
    currentSnapshot = buildSnapshot(cred.user, true);
    emitAccountChange();
    await syncUserProfileToFirestore(cred.user);
    return currentSnapshot;
  },

  getPendingOtpMode(): "signin" | "link" {
    return pendingPhoneMode;
  },

  async reauthenticateWithPassword(password: string): Promise<void> {
    const user = auth.currentUser;
    if (!user || !user.email) {
      throw new Error("No email/password session active.");
    }
    const cred = EmailAuthProvider.credential(user.email, password);
    await reauthenticateWithCredential(user, cred);
    (user as User & { __reauthTs?: number }).__reauthTs = Date.now();
  },

  async reauthenticateWithGoogle(): Promise<void> {
    const user = auth.currentUser;
    if (!user) throw new Error("No active session.");
    await reauthenticateWithPopup(user, googleProvider);
    (user as User & { __reauthTs?: number }).__reauthTs = Date.now();
  },

  async deleteAccount(): Promise<void> {
    const user = auth.currentUser;
    if (!user) {
      throw new Error("Please sign in before deleting your account.");
    }

    const lastSignInMs = user.metadata?.lastSignInTime
      ? Date.parse(user.metadata.lastSignInTime)
      : 0;
    const recentReauth = (user as User & { __reauthTs?: number }).__reauthTs || 0;
    if (
      lastSignInMs > 0 &&
      Date.now() - lastSignInMs > 4 * 60 * 1000 &&
      Date.now() - recentReauth > 4 * 60 * 1000
    ) {
      const err = new Error("Recent login required before deleting account.") as Error & { code?: string };
      err.code = "auth/requires-recent-login";
      throw err;
    }

    const snap = buildSnapshot(user, true);
    if (snap.isFullyVerified) {
      try {
        await user.getIdToken(true);
      } catch {
        // continue with current token
      }
      const entriesPath = `users/${user.uid}/travelEntries`;
      try {
        const entriesQ = query(
          collection(db, "users", user.uid, "travelEntries"),
          where("ownerId", "==", user.uid),
          limit(500)
        );
        const entriesSnap = await getDocs(entriesQ);
        for (const entryDoc of entriesSnap.docs) {
          try {
            await deleteDoc(entryDoc.ref);
          } catch (err) {
            handleFirestoreError(err, OperationType.DELETE, `${entriesPath}/${entryDoc.id}`);
          }
        }
      } catch {
        // user may not have a profile doc or travelEntries yet
      }

      const userPath = `users/${user.uid}`;
      try {
        await deleteDoc(doc(db, "users", user.uid));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes("permission") && !msg.includes("not-found")) {
          handleFirestoreError(err, OperationType.DELETE, userPath);
        }
      }
    }

    await deleteUser(user);
    pendingPhoneConfirmation = null;
    currentSnapshot = buildSnapshot(null, true);
    emitAccountChange();
  },

  async logout(): Promise<void> {
    await signOut(auth);
    pendingPhoneConfirmation = null;
    currentSnapshot = buildSnapshot(null, true);
    emitAccountChange();
  },
};

declare global {
  interface Window {
    spiritAuth?: typeof spiritAuth;
  }
}

window.spiritAuth = spiritAuth;
export default spiritAuth;

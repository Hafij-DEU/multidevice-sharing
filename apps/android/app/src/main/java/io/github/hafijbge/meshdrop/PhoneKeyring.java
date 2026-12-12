package io.github.hafijbge.meshdrop;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

import java.security.KeyFactory;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.spec.MGF1ParameterSpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;

final class PhoneKeyring {
    private static final String ID = "keyring-id";
    private static final String IV = "keyring-iv";
    private static final String BOX = "keyring-box";
    private static final String ALIAS = "meshdrop-ubuntu-keyring-storage";

    private PhoneKeyring() {}

    static boolean configured(Context context) {
        return PhoneLogin.settings(context).contains(BOX);
    }

    static void save(Context context, String id, String publicKey, byte[] password) throws Exception {
        byte[] encodedKey = PhoneLogin.decode(publicKey);
        if (!id.equals(PhoneLogin.encode(MessageDigest.getInstance("SHA-256").digest(encodedKey)))) {
            throw new SecurityException("The PC key did not match");
        }
        Cipher toPc = Cipher.getInstance("RSA/ECB/OAEPPadding");
        toPc.init(Cipher.ENCRYPT_MODE, KeyFactory.getInstance("RSA").generatePublic(new X509EncodedKeySpec(encodedKey)),
            new OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT));
        byte[] wrapped = toPc.doFinal(password);
        try {
            Cipher atRest = Cipher.getInstance("AES/GCM/NoPadding");
            atRest.init(Cipher.ENCRYPT_MODE, storageKey(true));
            atRest.updateAAD(id.getBytes(java.nio.charset.StandardCharsets.US_ASCII));
            if (!PhoneLogin.settings(context).edit().putString(ID, id)
                    .putString(IV, PhoneLogin.encode(atRest.getIV()))
                    .putString(BOX, PhoneLogin.encode(atRest.doFinal(wrapped))).commit()) {
                throw new IllegalStateException("Could not save keyring setup");
            }
        } finally {
            Arrays.fill(wrapped, (byte) 0);
        }
    }

    // Called only after Android has authorized the exact sign-in signature.
    static String forApproval(Context context, String id) throws Exception {
        var prefs = PhoneLogin.settings(context);
        if (id.isEmpty() || !id.equals(prefs.getString(ID, ""))) return null;
        Cipher atRest = Cipher.getInstance("AES/GCM/NoPadding");
        atRest.init(Cipher.DECRYPT_MODE, storageKey(false),
                new GCMParameterSpec(128, PhoneLogin.decode(prefs.getString(IV, ""))));
        atRest.updateAAD(id.getBytes(java.nio.charset.StandardCharsets.US_ASCII));
        byte[] wrapped = atRest.doFinal(PhoneLogin.decode(prefs.getString(BOX, "")));
        try {
            return PhoneLogin.encode(wrapped);
        } finally {
            Arrays.fill(wrapped, (byte) 0);
        }
    }

    static void forget(Context context) throws Exception {
        PhoneLogin.settings(context).edit().remove(ID).remove(IV).remove(BOX).commit();
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        store.deleteEntry(ALIAS);
    }

    private static SecretKey storageKey(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey key = (SecretKey) store.getKey(ALIAS, null);
        if (key != null) return key;
        if (!create) throw new java.security.KeyStoreException("Keyring setup is missing");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build());
        return generator.generateKey();
    }
}

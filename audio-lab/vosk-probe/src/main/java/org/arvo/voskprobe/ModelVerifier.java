package org.arvo.voskprobe;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** Byte identity to the previously tested mirror, NOT proof of official provenance. */
final class ModelVerifier {
    private static final String[][] FILES = {
        {"am/final.mdl", "15379548", "c58139052502c0d25d4d0776b0af0803b45f238a9a9473de9e7e93ce3e7024ee"},
        {"conf/mfcc.conf", "128", "cdb0d516e5b8886092f1d840c628107703a65b571dc3b16b888a9a3978958b96"},
        {"conf/model.conf", "289", "dd7178da0e99fdbe489816c1e9702c3daa28e02accacc2993e0becb7af33b80c"},
        {"graph/Gr.fst", "41476165", "16ab80deb396ad47fd336de13172907b0a49ee6eac55448e991852cf33a42ff5"},
        {"graph/HCLr.fst", "33718634", "c71ac432f72e441dd347bd8a60eab5ccf7c7ac5b450820786b7c0782ed93266d"},
        {"graph/disambig_tid.int", "50", "2da87a4d60dfea8bef8753bd65630715afa27957f62b6d906d594f77fffd7847"},
        {"graph/phones/word_boundary.int", "1266", "c5fd3a8dab9153b230bce38e6f74bf5a3f267f12d3d6d851c02baba6e7e2fe21"},
        {"ivector/final.dubm", "168048", "f19193771899d47c87468be766e01c26e2f19032cc66232200e3ad8c4b58a5c7"},
        {"ivector/final.ie", "9927287", "7aed9910c08888528f0082edd7c075753f396b47a50d24dea240379821beba34"},
        {"ivector/final.ie.id", "33", "9c1d71c94fcf6a087e5388b55c7a969dc237f0d9bbb4c1344e51c9772a3fc36c"},
        {"ivector/final.mat", "44975", "40ef340c0379c934b66a328452c8265323ea76055fadaff2dd13f411068d82e4"},
        {"ivector/global_cmvn.stats", "1083", "583069988ab98ab0a21b74a62e09202c382335276489bf81216563e416b572e0"},
        {"ivector/online_cmvn.conf", "95", "a2f3571754b64297cb7efb2e7ca3df61995c5a45fcbb97188f90613552bb2dfe"},
        {"ivector/splice.conf", "35", "9f0c5f7c82d18eaf25d8bce470efa9f7741f88411fe428774bc0a9bb69a24756"}
    };

    static void verify(File model) throws IOException {
        String base = model.getCanonicalPath() + File.separator;
        for (String[] item : FILES) {
            File file = new File(model, item[0]);
            if (!file.getCanonicalPath().startsWith(base) || !file.isFile() || file.length() != Long.parseLong(item[1]))
                throw new IOException("Missing or wrong-size model file: " + item[0]);
            try {
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                try (FileInputStream in = new FileInputStream(file)) {
                    byte[] buffer = new byte[65536];
                    int n;
                    while ((n = in.read(buffer)) != -1) digest.update(buffer, 0, n);
                }
                StringBuilder hash = new StringBuilder();
                for (byte b : digest.digest()) hash.append(String.format(java.util.Locale.ROOT, "%02x", b & 255));
                if (!hash.toString().equals(item[2])) throw new IOException("Model hash mismatch: " + item[0]);
            } catch (NoSuchAlgorithmException e) {
                throw new IOException("SHA-256 unavailable", e);
            }
        }
    }
}

package cn.memorymap.mobile;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import java.io.File;
import java.io.FileNotFoundException;

/** Only camera files explicitly granted to the chosen camera activity are reachable. */
public final class CaptureProvider extends ContentProvider {
    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "image/jpeg"; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (uri.getPathSegments().size() != 1 || !uri.getLastPathSegment().matches("[a-f0-9-]{36}\\.jpg")
                || uri.getQuery() != null) throw new FileNotFoundException("Invalid camera URI");
        try {
            File root = new File(getContext().getCacheDir(), "capture");
            if (!root.exists() && !root.mkdirs()) throw new FileNotFoundException("Cannot create camera cache");
            File file = new File(root, uri.getLastPathSegment());
            if (!file.getCanonicalFile().getParentFile().equals(root.getCanonicalFile())) throw new FileNotFoundException("Invalid camera path");
            int flags;
            if ("r".equals(mode)) flags = ParcelFileDescriptor.MODE_READ_ONLY;
            else if ("rw".equals(mode)) flags = ParcelFileDescriptor.MODE_READ_WRITE | ParcelFileDescriptor.MODE_CREATE;
            else if ("w".equals(mode) || "wt".equals(mode) || "rwt".equals(mode)) {
                flags = ParcelFileDescriptor.MODE_READ_WRITE | ParcelFileDescriptor.MODE_CREATE | ParcelFileDescriptor.MODE_TRUNCATE;
            } else throw new FileNotFoundException("Invalid camera file mode");
            return ParcelFileDescriptor.open(file, flags);
        } catch (java.io.IOException error) { throw new FileNotFoundException("Camera file unavailable"); }
    }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) { return null; }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}

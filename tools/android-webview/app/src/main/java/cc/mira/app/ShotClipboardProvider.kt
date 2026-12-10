package cc.mira.app

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException

/** Provides read access only to the specific PNG URI Android grants to a paste target. */
class ShotClipboardProvider : ContentProvider() {
    override fun onCreate(): Boolean = true

    override fun getType(uri: Uri): String = "image/png"

    private fun image(uri: Uri): File {
        val app = context ?: throw FileNotFoundException()
        val name = uri.pathSegments.singleOrNull()?.takeIf { NAME.matches(it) }
            ?: throw FileNotFoundException()
        return File(directory(app), name)
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (mode != "r") throw FileNotFoundException()
        return ParcelFileDescriptor.open(image(uri), ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?,
        selectionArgs: Array<out String>?, sortOrder: String?): Cursor {
        val file = image(uri)
        val columns = projection?.map { it }?.toTypedArray()
            ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        return MatrixCursor(columns).apply {
            if (file.isFile) addRow(columns.map { column ->
                when (column) {
                    OpenableColumns.DISPLAY_NAME -> "mira-screenshot.png"
                    OpenableColumns.SIZE -> file.length()
                    else -> null
                }
            })
        }
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException()
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()

    companion object {
        private val NAME = Regex("mira-[0-9a-f-]{36}\\.png")
        fun directory(context: Context): File = File(context.cacheDir, "shot-clipboard")
        fun uri(context: Context, image: File): Uri =
            Uri.Builder().scheme("content").authority("${context.packageName}.shot-clipboard").appendPath(image.name).build()
    }
}

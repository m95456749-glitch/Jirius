package com.jarvis.phone

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Instrumented checks for the local Room long-term companion memory. Runs on a device or
 * emulator only (needs the Android SQLite/Room runtime); the pure compaction logic is
 * covered on the JVM by [ConversationalMemoryTest].
 */
@RunWith(AndroidJUnit4::class)
class ConversationalMemoryInstrumentedTest {
    private lateinit var database: CompanionMemoryDatabase
    private lateinit var dao: CompanionMemoryDao

    @Before
    fun setUp() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        database = Room.inMemoryDatabaseBuilder(context, CompanionMemoryDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        dao = database.memories()
    }

    @After
    fun tearDown() {
        database.close()
    }

    @Test
    fun upsertReplacesByNormalizedKeyAndLooksUp() = runBlocking {
        val normalized = MemoryCompactor.normalize("اسم کاربر: علی")
        dao.upsert(CompanionMemoryEntity(normalized = normalized, text = "اسم کاربر: علی", kind = "name", updatedAtMs = 1_000, hits = 1))
        assertNotNull(dao.find(normalized))
        assertEquals(1, dao.count())

        // A REPLACE on the same unique normalized key updates in place, not duplicates.
        dao.upsert(CompanionMemoryEntity(id = dao.find(normalized)!!.id, normalized = normalized, text = "اسم کاربر: علی", kind = "name", updatedAtMs = 2_000, hits = 2))
        assertEquals(1, dao.count())
        assertEquals(2_000L, dao.find(normalized)?.updatedAtMs)
    }

    @Test
    fun trimKeepsTheMostRecentRows() = runBlocking {
        for (i in 1..10) {
            dao.upsert(CompanionMemoryEntity(normalized = "fact-$i", text = "fact $i", kind = "fact", updatedAtMs = i * 1_000L, hits = 1))
        }
        dao.trimTo(keep = 4)
        assertEquals(4, dao.count())
        val recent = dao.recent(10).map { it.normalized }
        assertTrue("fact-10" in recent)
        assertTrue("fact-1" !in recent)
    }

    @Test
    fun byKindFiltersAndOrdersByHits() = runBlocking {
        dao.upsert(CompanionMemoryEntity(normalized = "a", text = "a", kind = "preference", updatedAtMs = 1_000, hits = 1))
        dao.upsert(CompanionMemoryEntity(normalized = "b", text = "b", kind = "preference", updatedAtMs = 2_000, hits = 5))
        dao.upsert(CompanionMemoryEntity(normalized = "c", text = "c", kind = "fact", updatedAtMs = 3_000, hits = 9))
        val prefs = dao.byKind("preference", 10)
        assertEquals(listOf("b", "a"), prefs.map { it.normalized })
    }

    @Test
    fun deleteAndClearRemoveRows() = runBlocking {
        dao.upsert(CompanionMemoryEntity(normalized = "x", text = "x", kind = "fact", updatedAtMs = 1_000, hits = 1))
        dao.upsert(CompanionMemoryEntity(normalized = "y", text = "y", kind = "fact", updatedAtMs = 2_000, hits = 1))
        dao.delete("x")
        assertNull(dao.find("x"))
        assertNotNull(dao.find("y"))
        dao.clear()
        assertEquals(0, dao.count())
        assertNotEquals(1, dao.count())
    }
}

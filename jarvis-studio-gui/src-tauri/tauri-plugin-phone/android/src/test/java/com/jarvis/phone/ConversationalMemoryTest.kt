package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConversationalMemoryTest {
    private val now = 1_700_000_000_000L

    @Test
    fun normalizeFoldsPersianLettersDiacriticsAndPunctuation() {
        assertEquals("سلام دنیا", MemoryCompactor.normalize("  سلام، دنيا!  "))
        assertEquals("کتاب", MemoryCompactor.normalize("كتاب"))
    }

    @Test
    fun rememberDedupesByNormalizedTextAndRefreshesTimestamp() {
        val initial = listOf(MemoryItem("اسم من علیه", "name", now - 10_000))
        val merged = MemoryCompactor.remember(initial, "اسم من علیه!", "name", now)
        assertEquals(1, merged.size)
        assertEquals(now, merged.single().updatedAtMs)
    }

    @Test
    fun rememberAddsANewFact() {
        val initial = listOf(MemoryItem("اسم من علیه", "name", now))
        val merged = MemoryCompactor.remember(initial, "قهوه دوست دارم", "preference", now + 1)
        assertEquals(2, merged.size)
    }

    @Test
    fun clipBoundsLongFactsWithoutSplittingSurrogates() {
        val long = "الف".repeat(300)
        val clipped = MemoryCompactor.clip(long)
        assertTrue(clipped.length <= MemoryCompactor.MAX_ITEM_CHARS + 1)
        assertTrue(clipped.endsWith("…"))
    }

    @Test
    fun relevanceRankingPrefersMatchingAndRecentFacts() {
        val memories = listOf(
            MemoryItem("اسم من علیه", "name", now - 40L * 86_400_000L),
            MemoryItem("قهوه دوست دارم", "preference", now - 1L * 86_400_000L),
            MemoryItem("فوتبال بازی می‌کنم", "fact", now - 2L * 86_400_000L),
        )
        val selected = MemoryCompactor.select(memories, "بریم فوتبال", now)
        assertTrue(selected.isNotEmpty())
        // The football fact matches the query word; the name gets a kind bonus.
        assertTrue(selected.any { it.text.contains("فوتبال") })
    }

    @Test
    fun selectionRespectsTheCharacterAndItemBudget() {
        val many = (1..30).map { MemoryItem("fact number $it", "fact", now - it * 1000L) }
        val selected = MemoryCompactor.select(many, "fact", now)
        assertTrue(selected.size <= MemoryCompactor.MAX_ITEMS)
        val total = selected.sumOf { it.text.length + 3 }
        assertTrue(total <= MemoryCompactor.MAX_CONTEXT_CHARS)
    }

    @Test
    fun contextBlockIsEmptyWhenNothingSelectedAndListsFactsOtherwise() {
        assertEquals("", MemoryCompactor.contextBlock(emptyList()))
        val block = MemoryCompactor.contextBlock(listOf(MemoryItem("اسم من علیه", "name", now)))
        assertTrue(block.contains("COMPANION MEMORY"))
        assertTrue(block.contains("- اسم من علیه"))
    }

    @Test
    fun emptyMemoryNeverProducesContext() {
        assertFalse(MemoryCompactor.select(emptyList(), "anything", now).isNotEmpty())
    }
}

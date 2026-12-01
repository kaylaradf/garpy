package com.garp.tracker.data

import io.ktor.client.*
import io.ktor.client.engine.cio.*
import io.ktor.client.plugins.contentnegotiation.*
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.serialization.kotlinx.json.*
import kotlinx.serialization.json.Json

/**
 * HTTP client for GARP v2 Node.js backend (default port 3000).
 * Validates HTTP status codes and surfaces backend Indonesian error messages cleanly.
 */
class GarpApi(baseUrl: String) {

    private val rootUrl = baseUrl.trim().trimEnd('/')

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        explicitNulls = false
    }

    private val client = HttpClient(CIO) {
        install(ContentNegotiation) { json(json) }
        expectSuccess = false
    }

    private suspend fun ensureOk(resp: HttpResponse): String {
        val text = resp.bodyAsText()
        if (!resp.status.isSuccess()) {
            val apiErr = runCatching { json.decodeFromString<ApiErrorResponse>(text).error }.getOrNull()
            throw IllegalStateException(apiErr ?: "HTTP ${resp.status.value}")
        }
        return text
    }

    suspend fun orders(): List<Order> {
        val text = ensureOk(client.get("$rootUrl/api/orders"))
        return json.decodeFromString(text)
    }

    suspend fun order(id: String): Order {
        val text = ensureOk(client.get("$rootUrl/api/orders/$id"))
        return json.decodeFromString(text)
    }

    suspend fun stats(): Stats {
        val text = ensureOk(client.get("$rootUrl/api/stats"))
        return json.decodeFromString(text)
    }

    /** Supports single-link or multi-link shared Grab text; returns all created orders. */
    suspend fun addOrder(rawText: String): List<Order> {
        val resp = client.post("$rootUrl/api/orders") {
            contentType(ContentType.Application.Json)
            setBody(AddOrderRequest(link = rawText))
        }
        val text = ensureOk(resp)
        return if (text.trimStart().startsWith("{\"orders\"")) {
            json.decodeFromString<MultiOrderResponse>(text).orders
        } else {
            listOf(json.decodeFromString<Order>(text))
        }
    }

    suspend fun refreshOrder(id: String): Order {
        val text = ensureOk(client.post("$rootUrl/api/orders/$id/refresh"))
        return json.decodeFromString(text)
    }

    suspend fun deleteOrder(id: String) {
        ensureOk(client.delete("$rootUrl/api/orders/$id"))
    }

    suspend fun startDemo(): List<Order> {
        val text = ensureOk(client.post("$rootUrl/api/demo/start"))
        return json.decodeFromString<MultiOrderResponse>(text).orders
    }

    suspend fun clearDemo() {
        ensureOk(client.post("$rootUrl/api/demo/clear"))
    }

    fun close() = client.close()

    companion object {
        const val DEFAULT_BASE_URL: String = "http://10.0.2.2:3000"
    }
}

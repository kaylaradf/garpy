package com.garp.tracker.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.garp.tracker.data.GarpApi
import com.garp.tracker.data.Order
import com.garp.tracker.data.Stats
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

data class AppState(
    val orders: List<Order> = emptyList(),
    val selectedOrderId: String? = null,
    val detailOrder: Order? = null,
    val stats: Stats? = null,
    val loading: Boolean = false,
    val error: String? = null,
) {
    val activeOrders: List<Order>
        get() = orders.filter { it.isActive }

    val selectedActiveOrder: Order?
        get() {
            val actives = activeOrders
            return actives.firstOrNull { it.id == selectedOrderId } ?: actives.firstOrNull()
        }

    val hasDemo: Boolean
        get() = orders.any { it.isDemo }
}

class GarpViewModel(serverUrl: String) : ViewModel() {

    private val api = GarpApi(serverUrl)

    var state by mutableStateOf(AppState())
        private set

    init {
        refresh()
        // Periodic sync every 5 seconds aligned with GARP v2 poller
        viewModelScope.launch {
            while (true) {
                delay(5000)
                runCatching { refresh(silent = true) }
            }
        }
    }

    fun selectOrder(id: String) {
        state = state.copy(selectedOrderId = id)
    }

    fun clearError() {
        state = state.copy(error = null)
    }

    fun refresh(silent: Boolean = false) {
        viewModelScope.launch {
            if (!silent) state = state.copy(loading = true, error = null)
            try {
                val stats = api.stats()
                val orders = api.orders()
                val currentSel = state.selectedOrderId
                val actives = orders.filter { it.isActive }
                val nextSel = when {
                    actives.any { it.id == currentSel } -> currentSel
                    actives.isNotEmpty() -> actives.first().id
                    else -> null
                }
                state = state.copy(
                    stats = stats,
                    orders = orders,
                    selectedOrderId = nextSel,
                    loading = false,
                    error = null,
                )
            } catch (e: Exception) {
                state = state.copy(
                    loading = false,
                    error = if (silent) state.error else (e.message ?: "Gagal memuat data"),
                )
            }
        }
    }

    fun loadDetail(id: String) {
        viewModelScope.launch {
            runCatching { api.order(id) }
                .onSuccess { detail -> state = state.copy(detailOrder = detail) }
        }
    }

    fun refreshSingleOrder(id: String) {
        viewModelScope.launch {
            runCatching { api.refreshOrder(id) }
                .onSuccess { updated ->
                    state = state.copy(
                        orders = state.orders.map { if (it.id == updated.id) updated else it },
                        detailOrder = if (state.detailOrder?.id == updated.id) updated else state.detailOrder,
                    )
                }
                .onFailure { e -> state = state.copy(error = e.message) }
        }
    }

    fun addOrder(link: String, onAdded: (String) -> Unit = {}) {
        viewModelScope.launch {
            state = state.copy(loading = true, error = null)
            try {
                val created = api.addOrder(link)
                val firstId = created.firstOrNull()?.id
                if (firstId != null) {
                    state = state.copy(selectedOrderId = firstId)
                }
                refresh(silent = true)
                if (firstId != null) onAdded(firstId)
            } catch (e: Exception) {
                state = state.copy(loading = false, error = e.message ?: "Gagal menambah pesanan")
            }
        }
    }

    fun deleteOrder(id: String) {
        viewModelScope.launch {
            try {
                api.deleteOrder(id)
                val remaining = state.orders.filterNot { it.id == id }
                state = state.copy(
                    orders = remaining,
                    selectedOrderId = if (state.selectedOrderId == id) remaining.firstOrNull { it.isActive }?.id else state.selectedOrderId,
                )
                refresh(silent = true)
            } catch (e: Exception) {
                state = state.copy(error = e.message ?: "Gagal menghapus pesanan")
            }
        }
    }

    fun toggleDemo() {
        viewModelScope.launch {
            try {
                if (state.hasDemo) {
                    api.clearDemo()
                } else {
                    val created = api.startDemo()
                    created.firstOrNull()?.id?.let { state = state.copy(selectedOrderId = it) }
                }
                refresh(silent = true)
            } catch (e: Exception) {
                state = state.copy(error = e.message ?: "Gagal menjalankan simulasi")
            }
        }
    }

    override fun onCleared() {
        api.close()
        super.onCleared()
    }
}

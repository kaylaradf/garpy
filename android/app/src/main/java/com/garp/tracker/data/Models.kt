package com.garp.tracker.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
data class OrderEvent(
    @SerialName("id") val id: Long = 0,
    @SerialName("ts") val ts: String = "",
    @SerialName("kind") val kind: String = "",
    @SerialName("text") val text: String = "",
)

@Serializable
data class Order(
    @SerialName("id") val id: String,
    @SerialName("share_id") val shareId: String? = null,
    @SerialName("booking_code") val bookingCode: String? = null,
    @SerialName("merchant") val merchant: String? = null,
    @SerialName("status") val status: String = "prepare",
    @SerialName("status_message") val statusMessage: String? = null,
    @SerialName("eta_seconds") val etaSeconds: Long? = null,
    @SerialName("progress") val progress: Int = 0,
    @SerialName("driver_name") val driverName: String? = null,
    @SerialName("driver_vehicle") val driverVehicle: String? = null,
    @SerialName("driver_plate") val driverPlate: String? = null,
    @SerialName("driver_rating") val driverRating: Double? = null,
    @SerialName("driver_photo") val driverPhoto: String? = null,
    @SerialName("driver_lat") val driverLat: Double? = null,
    @SerialName("driver_lng") val driverLng: Double? = null,
    @SerialName("pickup_lat") val pickupLat: Double? = null,
    @SerialName("pickup_lng") val pickupLng: Double? = null,
    @SerialName("dest_lat") val destLat: Double? = null,
    @SerialName("dest_lng") val destLng: Double? = null,
    @SerialName("dest_text") val destText: String? = null,
    @SerialName("route") val route: List<List<Double>>? = null,
    @SerialName("traffic") val traffic: List<Int>? = null,
    @SerialName("multi_stop") val multiStop: Boolean = false,
    @SerialName("link") val link: String? = null,
    @SerialName("error") val error: String? = null,
    @SerialName("is_demo") val isDemo: Boolean = false,
    @SerialName("created_at") val createdAt: String? = null,
    @SerialName("updated_at") val updatedAt: String? = null,
    @SerialName("complete_time") val completeTime: String? = null,
    @SerialName("events") val events: List<OrderEvent> = emptyList(),
) {
    val isActive: Boolean
        get() = status in setOf("prepare", "allocated", "ontheway")
}

@Serializable
data class MerchantCount(
    @SerialName("name") val name: String = "",
    @SerialName("count") val count: Int = 0,
)

@Serializable
data class Stats(
    @SerialName("total") val total: Int = 0,
    @SerialName("active") val active: Int = 0,
    @SerialName("completed") val completed: Int = 0,
    @SerialName("cancelled") val cancelled: Int = 0,
    @SerialName("value") val value: Long = 0,
    @SerialName("daily") val daily: Map<String, Int> = emptyMap(),
    @SerialName("top_merchants") val topMerchants: List<MerchantCount> = emptyList(),
    @SerialName("avg_eta_seconds") val avgEtaSeconds: Long? = null,
    @SerialName("today") val today: String? = null,
    @SerialName("today_count") val todayCount: Int = 0,
    @SerialName("status_breakdown") val statusBreakdown: Map<String, Int> = emptyMap(),
)

@Serializable
data class AddOrderRequest(
    @SerialName("link") val link: String,
)

@Serializable
data class MultiOrderResponse(
    @SerialName("orders") val orders: List<Order> = emptyList(),
)

@Serializable
data class ApiErrorResponse(
    @SerialName("error") val error: String? = null,
)

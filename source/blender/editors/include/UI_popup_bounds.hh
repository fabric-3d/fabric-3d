/* SPDX-License-Identifier: GPL-2.0-or-later */
#pragma once
struct ARegion;
struct rcti;
namespace blender::ui {
/** Visible popup content in window pixels, excluding the shadow/safety margin. */
bool popup_region_content_bounds(const ARegion *region, rcti *bounds);
}

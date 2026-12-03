/* SPDX-FileCopyrightText: 2026 Fabric3D Authors
 * SPDX-License-Identifier: GPL-2.0-or-later */

/** Native Fabric conversation browser and storyboard; shares Blender's Main and window. */
#include "MEM_guardedalloc.h"
#include "BLI_listbase.hh"
#include "BLI_rect.hh"
#include "BLI_string_utf8.hh"
#include "BKE_context.hh"
#include "BKE_screen.hh"
#include "BLO_read_write.hh"
#include "DNA_space_types.h"
#include "DNA_windowmanager_types.h"
#include "RNA_access.hh"
#include "RNA_define.hh"
#include "ED_screen.hh"
#include "ED_space_api.hh"
#include "UI_interface.hh"
#include "UI_interface_layout.hh"
#include "UI_resources.hh"
#include "UI_view2d.hh"
#include "WM_api.hh"
#include "WM_types.hh"

namespace blender {

static SpaceLink *fabric_create(const ScrArea *, const Scene *)
{
  SpaceFabric *space = MEM_new<SpaceFabric>("Fabric editor");
  space->spacetype = SPACE_FABRIC;
  ARegion *header = BKE_area_region_new();
  header->regiontype = RGN_TYPE_HEADER;
  header->alignment = RGN_ALIGN_TOP;
  header->flag |= RGN_FLAG_HIDDEN;
  BLI_addtail(&space->regionbase, header);
  ARegion *nav = BKE_area_region_new();
  nav->regiontype = RGN_TYPE_NAV_BAR;
  nav->alignment = RGN_ALIGN_LEFT;
  nav->sizex = 50;
  nav->flag |= RGN_FLAG_NO_USER_RESIZE;
  BLI_addtail(&space->regionbase, nav);
  ARegion *usage = BKE_area_region_new();
  usage->regiontype = RGN_TYPE_FOOTER;
  usage->alignment = RGN_ALIGN_BOTTOM;
  usage->sizey = 70;
  usage->flag |= RGN_FLAG_NO_USER_RESIZE;
  BLI_addtail(&space->regionbase, usage);
  ARegion *main = BKE_area_region_new();
  main->regiontype = RGN_TYPE_WINDOW;
  BLI_addtail(&space->regionbase, main);
  return reinterpret_cast<SpaceLink *>(space);
}

static wmOperatorStatus fabric_reference_drop_exec(bContext *C, wmOperator *op)
{
  wmOperatorType *type = WM_operatortype_find("FABRIC_OT_board_import", true);
  if (!type) {
    return OPERATOR_CANCELLED;
  }
  PointerRNA props = WM_operator_properties_create_ptr(type);
  char filepath[FILE_MAX];
  RNA_string_get(op->ptr, "filepath", filepath);
  RNA_string_set(&props, "filepath", filepath);
  const wmOperatorStatus status = WM_operator_name_call_ptr(
      C, type, wm::OpCallContext::ExecDefault, &props, nullptr);
  WM_operator_properties_free(&props);
  return status;
}
static void FABRIC_OT_reference_drop(wmOperatorType *type)
{
  type->name = "Add reference image";
  type->idname = "FABRIC_OT_reference_drop";
  type->exec = fabric_reference_drop_exec;
  type->flag = OPTYPE_INTERNAL;
  RNA_def_string_file_path(type->srna, "filepath", nullptr, FILE_MAX, "File Path", "Reference image");
}
static void fabric_operatortypes()
{
  WM_operatortype_append(FABRIC_OT_reference_drop);
}
static bool fabric_image_drop_poll(bContext *C, wmDrag *drag, const wmEvent *)
{
  const auto *space = reinterpret_cast<SpaceFabric *>(CTX_wm_space_data(C));
  return space->role == 1 && drag->type == WM_DRAG_PATH &&
         WM_drag_get_path_file_type(drag) == FILE_TYPE_IMAGE;
}
static void fabric_image_drop_copy(bContext *, wmDrag *drag, wmDropBox *drop)
{
  RNA_string_set(drop->ptr, "filepath", WM_drag_get_single_path(drag));
}
static void fabric_dropboxes()
{
  ListBaseT<wmDropBox> *boxes = WM_dropboxmap_find("Fabric", SPACE_FABRIC, RGN_TYPE_WINDOW);
  WM_dropbox_add(boxes, "FABRIC_OT_reference_drop", fabric_image_drop_poll,
                 fabric_image_drop_copy, nullptr, nullptr);
}
static void fabric_free(SpaceLink *) {}
static SpaceLink *fabric_duplicate(SpaceLink *space) { return MEM_dupalloc(space); }
static void fabric_panel_init(wmWindowManager *wm, ARegion *region)
{
  ED_region_panels_init(wm, region);
  if (region->regiontype == RGN_TYPE_WINDOW) {
    ListBaseT<wmDropBox> *dropboxes = WM_dropboxmap_find("Fabric", SPACE_FABRIC, RGN_TYPE_WINDOW);
    WM_event_add_dropbox_handler(&region->runtime->handlers, dropboxes);
  }
  if (region->regiontype == RGN_TYPE_NAV_BAR) {
    region->v2d.scroll = {};
    region->flag |= RGN_FLAG_NO_USER_RESIZE;
  }
  region->flag &= ~RGN_FLAG_INDICATE_OVERFLOW;
}
static void fabric_panel_draw(const bContext *C, ARegion *region)
{
  ED_region_panels_layout(C, region);
  if (ELEM(region->regiontype, RGN_TYPE_NAV_BAR, RGN_TYPE_FOOTER)) {
    /* Panel layout reinstates a left scrollbar. These short fixed controls
     * never scroll, so remove it after layout, before any pixels are drawn. */
    region->v2d.scroll = {};
  }
  ED_region_panels_draw(C, region);
}
static void fabric_header_init(wmWindowManager *, ARegion *region)
{
  ED_region_header_init(region);
}
static void fabric_header_draw(const bContext *C, ARegion *region)
{
  ED_region_clear(C, region, TH_HEADER);
  BLI_rctf_init(&region->v2d.cur, 0, region->winx, 0, region->winy);
  region->v2d.tot = region->v2d.cur;
  ui::view2d_view_ortho(&region->v2d);
  for (HeaderType &type : region->runtime->type->headertypes) {
    if (type.poll && !type.poll(C, &type)) continue;
    ui::Block *block = ui::block_begin(C, region, type.idname, ui::EmbossType::Emboss);
    ui::Layout &layout = ui::block_layout(block, ui::LayoutDirection::Vertical,
        ui::LayoutType::Panel, 8 * UI_SCALE_FAC, region->winy - 5 * UI_SCALE_FAC,
        region->winx - 16 * UI_SCALE_FAC, 1, 0, ui::style_get_dpi());
    Header header = {};
    header.type = &type;
    header.layout = &layout;
    type.draw(C, &header);
    ui::block_layout_resolve(block);
    ui::block_end(C, block);
    ui::blocklist_update_window_matrix(C, &region->runtime->uiblocks);
    ui::block_draw(C, block);
  }
  ui::view2d_view_restore(C);
}
static bool fabric_navigation_poll(const RegionPollParams *params)
{
  return reinterpret_cast<SpaceFabric *>(params->area->spacedata.first())->role == 0;
}
static void fabric_listener(const wmRegionListenerParams *params)
{
  ED_region_tag_redraw(params->region);
}
static void fabric_blend_write(ScreenBlendWriteData &screen_writer, SpaceLink *space)
{
  screen_writer.writer->write_struct_cast<SpaceFabric>(space);
}

void ED_spacetype_fabric()
{
  std::unique_ptr<SpaceType> type = std::make_unique<SpaceType>();
  type->spaceid = SPACE_FABRIC;
  type->struct_size = sizeof(SpaceFabric);
  type->iconid = ICON_COMMUNITY;
  STRNCPY_UTF8(type->name, "Fabric");
  type->create = fabric_create;
  type->free = fabric_free;
  type->duplicate = fabric_duplicate;
  type->blend_write = fabric_blend_write;
  type->dropboxes = fabric_dropboxes;
  type->operatortypes = fabric_operatortypes;

  ARegionType *region = MEM_new_zeroed<ARegionType>("Fabric conversation and reference content");
  region->regionid = RGN_TYPE_WINDOW;
  region->keymapflag = ED_KEYMAP_UI | ED_KEYMAP_VIEW2D;
  region->init = fabric_panel_init;
  region->draw = fabric_panel_draw;
  region->listener = fabric_listener;
  BLI_addhead(&type->regiontypes, region);

  region = MEM_new_zeroed<ARegionType>("Fabric original navigation rail");
  region->regionid = RGN_TYPE_NAV_BAR;
  region->prefsizex = 50;
  region->keymapflag = ED_KEYMAP_UI;
  region->poll = fabric_navigation_poll;
  region->init = fabric_panel_init;
  region->draw = fabric_panel_draw;
  region->listener = fabric_listener;
  BLI_addhead(&type->regiontypes, region);

  region = MEM_new_zeroed<ARegionType>("Fabric usage summary");
  region->regionid = RGN_TYPE_FOOTER;
  region->prefsizey = 70;
  region->keymapflag = ED_KEYMAP_UI;
  region->poll = fabric_navigation_poll;
  region->init = fabric_panel_init;
  region->draw = fabric_panel_draw;
  region->listener = fabric_listener;
  BLI_addhead(&type->regiontypes, region);

  region = MEM_new_zeroed<ARegionType>("Fabric storyboard viewer tabs");
  region->regionid = RGN_TYPE_HEADER;
  region->prefsizey = 69;
  region->keymapflag = ED_KEYMAP_UI | ED_KEYMAP_VIEW2D | ED_KEYMAP_HEADER;
  region->init = fabric_header_init;
  region->draw = fabric_header_draw;
  region->listener = fabric_listener;
  BLI_addhead(&type->regiontypes, region);
  BKE_spacetype_register(std::move(type));
}
}  // namespace blender

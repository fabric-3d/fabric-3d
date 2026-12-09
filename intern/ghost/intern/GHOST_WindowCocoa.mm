/* SPDX-FileCopyrightText: 2001-2002 NaN Holding BV. All rights reserved.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later */

#include "GHOST_WindowCocoa.hh"
#include <vector>
#include <deque>
#include <string>

#include "GHOST_ContextNone.hh"
#include "GHOST_Debug.hh"

#include "GHOST_ContextMTL.hh"
#include "GHOST_GestureHandlerCocoa.hh"
#include "GHOST_SystemCocoa.hh"
#include "GHOST_WindowViewCocoa.hh"

#ifdef WITH_VULKAN_BACKEND
#  include "GHOST_ContextVK.hh"
#endif

#import <Cocoa/Cocoa.h>
#import <Metal/Metal.h>
#import <WebKit/WebKit.h>
#import <ImageIO/ImageIO.h>
#import <objc/runtime.h>

/* Cover the native startup layout before the first window is ordered onscreen.
 * Hand off only after the web loading screen has painted, not just loaded. */
@interface FabricStartupCover : NSView
@end

@implementation FabricStartupCover
- (BOOL)isOpaque { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }
- (void)drawRect:(NSRect)dirty
{
  const BOOL dark = [[self.effectiveAppearance bestMatchFromAppearancesWithNames:
      @[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]] isEqual:NSAppearanceNameDarkAqua];
  NSColor *paper = dark ? [NSColor colorWithWhite:43.0 / 255 alpha:1] :
      [NSColor colorWithRed:240.0 / 255 green:239.0 / 255 blue:233.0 / 255 alpha:1];
  [paper setFill];
  NSRectFill(self.bounds);
  const CGFloat center = (self.bounds.size.height - 29) / 2;
  NSString *path = [NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:
      @"fabric-simple-ui/icons/fabric-3d.png"];
  NSImage *logo = [[NSImage alloc] initWithContentsOfFile:path];
  [logo drawInRect:NSMakeRect((self.bounds.size.width - 64) / 2, center + 1, 64, 64)
          fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1];
  [logo release];
  NSDictionary *wordStyle = @{NSFontAttributeName:[NSFont systemFontOfSize:13 weight:NSFontWeightSemibold],
      NSKernAttributeName:@2.3, NSForegroundColorAttributeName:dark ? NSColor.whiteColor : NSColor.labelColor};
  NSString *word = @"FABRIC 3D";
  [word drawAtPoint:NSMakePoint((self.bounds.size.width - [word sizeWithAttributes:wordStyle].width) / 2,
                                center - 31) withAttributes:wordStyle];
  NSDictionary *statusStyle = @{NSFontAttributeName:[NSFont systemFontOfSize:14],
      NSForegroundColorAttributeName:dark ? [NSColor colorWithWhite:.68 alpha:1] : NSColor.secondaryLabelColor};
  NSString *status = @"Starting Fabric…";
  [status drawAtPoint:NSMakePoint((self.bounds.size.width - [status sizeWithAttributes:statusStyle].width) / 2,
                                  center - 65) withAttributes:statusStyle];
}
@end

static char fabric_startup_cover_key;
static bool fabric_startup_installed = false;

static NSView *fabric_startup_cover(NSWindow *window)
{
  return (NSView *)objc_getAssociatedObject(window, &fabric_startup_cover_key);
}

static void fabric_startup_install(NSWindow *window)
{
  if (fabric_startup_installed || getenv("FABRIC_UI_NATIVE_ONLY")) return;
  NSString *html = [NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:@"fabric-simple-ui/index.html"];
  if (![NSFileManager.defaultManager fileExistsAtPath:html]) return;
  fabric_startup_installed = true;
  FabricStartupCover *cover = [[FabricStartupCover alloc] initWithFrame:window.contentView.bounds];
  cover.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
  cover.wantsLayer = YES;
  cover.accessibilityLabel = @"Loading Fabric3D";
  [window.contentView addSubview:cover positioned:NSWindowAbove relativeTo:nil];
  objc_setAssociatedObject(window, &fabric_startup_cover_key, cover, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  [cover setNeedsDisplay:YES];
  [cover release];
}

static void fabric_startup_finish(NSWindow *window)
{
  NSView *cover = fabric_startup_cover(window);
  if (!cover) return;
  [cover removeFromSuperview];
  objc_setAssociatedObject(window, &fabric_startup_cover_key, nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

/* --------------------------------------------------------------------
 * Blender window delegate object.
 */

@interface BlenderWindowDelegate : NSObject <NSWindowDelegate>

@property(nonatomic, readonly, assign) GHOST_SystemCocoa *systemCocoa;
@property(nonatomic, readonly, assign) GHOST_WindowCocoa *windowCocoa;

- (instancetype)initWithSystemCocoa:(GHOST_SystemCocoa *)sysCocoa
                        windowCocoa:(GHOST_WindowCocoa *)winCocoa;
- (void)windowDidBecomeKey:(NSNotification *)notification;
- (void)windowDidResignKey:(NSNotification *)notification;
- (void)windowDidExpose:(NSNotification *)notification;
- (void)windowDidResize:(NSNotification *)notification;
- (void)windowDidMove:(NSNotification *)notification;
- (void)windowWillMove:(NSNotification *)notification;
- (BOOL)windowShouldClose:(id)sender;
- (void)windowDidChangeBackingProperties:(NSNotification *)notification;

@end

@implementation BlenderWindowDelegate : NSObject

@synthesize systemCocoa = system_cocoa_;
@synthesize windowCocoa = window_cocoa_;

- (instancetype)initWithSystemCocoa:(GHOST_SystemCocoa *)sysCocoa
                        windowCocoa:(GHOST_WindowCocoa *)winCocoa
{
  self = [super init];

  if (self) {
    system_cocoa_ = sysCocoa;
    window_cocoa_ = winCocoa;
  }

  return self;
}

- (void)windowDidBecomeKey:(NSNotification *)notification
{
  system_cocoa_->handleWindowEvent(GHOST_kEventWindowActivate, window_cocoa_);
  /* Workaround for broken app-switching when combining Command-Tab and mission-control. */
  [(NSWindow *)window_cocoa_->getOSWindow() orderFrontRegardless];
}

- (void)windowDidResignKey:(NSNotification *)notification
{
  system_cocoa_->handleWindowEvent(GHOST_kEventWindowDeactivate, window_cocoa_);
}

- (void)windowDidExpose:(NSNotification *)notification
{
  system_cocoa_->handleWindowEvent(GHOST_kEventWindowUpdate, window_cocoa_);
}

- (void)windowDidMove:(NSNotification *)notification
{
  system_cocoa_->handleWindowEvent(GHOST_kEventWindowMove, window_cocoa_);
}

- (void)windowWillMove:(NSNotification *)notification
{
  system_cocoa_->handleWindowEvent(GHOST_kEventWindowMove, window_cocoa_);
}

- (void)windowWillEnterFullScreen:(NSNotification *)notification
{
  window_cocoa_->setImmediateDraw(true);
}

- (void)windowDidEnterFullScreen:(NSNotification *)notification
{
  /* macOS does not send a window resize event when switching between zoomed
   * and full-screen, when automatic show/hide of dock and menu bar are enabled.
   * Send our own to prevent artifacts. */
  system_cocoa_->handleWindowEvent(GHOST_kEventWindowSize, window_cocoa_);

  window_cocoa_->setImmediateDraw(false);
}

- (void)windowWillExitFullScreen:(NSNotification *)notification
{
  window_cocoa_->setImmediateDraw(true);
}

- (void)windowDidExitFullScreen:(NSNotification *)notification
{
  /* See comment for windowWillEnterFullScreen. */
  system_cocoa_->handleWindowEvent(GHOST_kEventWindowSize, window_cocoa_);
  window_cocoa_->setImmediateDraw(false);
}

- (void)windowDidResize:(NSNotification *)notification
{
#if 0
  if (![[notification object] inLiveResize])
#endif
  {
    /* Send event only once, at end of resize operation (when user has released mouse button). */
    system_cocoa_->handleWindowEvent(GHOST_kEventWindowSize, window_cocoa_);
  }
  /* Live resize, send event, gets handled in wm_window.c.
   * Needed because live resize runs in a modal loop, not letting main loop run */
  if ([[notification object] inLiveResize]) {
    system_cocoa_->dispatchEvents();
  }
}

- (void)windowDidChangeBackingProperties:(NSNotification *)notification
{
  system_cocoa_->handleWindowEvent(GHOST_kEventNativeResolutionChange, window_cocoa_);
  system_cocoa_->handleWindowEvent(GHOST_kEventWindowSize, window_cocoa_);
}

- (BOOL)windowShouldClose:(id)sender;
{
  /* Let Blender close the window rather than closing immediately. */
  system_cocoa_->handleWindowEvent(GHOST_kEventWindowClose, window_cocoa_);
  return false;
}

@end

@interface BlenderWindow : NSWindow {
 @public
  std::vector<std::pair<CGFloat, CGFloat>> fabricTitlebarControls_;
  CGFloat fabricTitlebarHeight_;
  WKWebView *fabricWebView_;
  std::vector<NSRect> fabricNativePopups_;
  BOOL fabricPopupHadWebFocus_;
  BOOL fabricNativeModal_;
  BOOL fabricSimple_;
  id fabricWebBridge_;
  NSInteger fabricWebPort_;
  BOOL fabricCustomPopup_;
  std::string fabricChatLayout_;
}

@property(nonatomic, readonly, assign) GHOST_SystemCocoa *systemCocoa;
@property(nonatomic, readonly, assign) GHOST_WindowCocoa *windowCocoa;
@property(nonatomic, readonly, assign) GHOST_TDragnDropTypes draggedObjectType;

- (instancetype)initWithSystemCocoa:(GHOST_SystemCocoa *)sysCocoa
                        windowCocoa:(GHOST_WindowCocoa *)winCocoa
                        contentRect:(NSRect)contentRect
                          styleMask:(NSWindowStyleMask)style
                            backing:(NSBackingStoreType)backingStoreType
                              defer:(BOOL)flag;

@end

/* Secondary windows use square chrome; the main window keeps AppKit decorations. */
@interface FabricPopupTitlebar : NSView
@end
@implementation FabricPopupTitlebar
- (void)drawRect:(NSRect)dirtyRect
{
  [self.window.backgroundColor setFill];
  NSRectFill(self.bounds);
  NSDictionary *attributes = @{NSFontAttributeName: [NSFont systemFontOfSize:13 weight:NSFontWeightMedium],
                               NSForegroundColorAttributeName: NSColor.labelColor};
  [self.window.title drawAtPoint:NSMakePoint(12, 7) withAttributes:attributes];
  [[NSColor separatorColor] setFill];
  NSRectFill(NSMakeRect(0, 0, self.bounds.size.width, 1));
}
- (void)mouseDown:(NSEvent *)event
{
  [self.window performWindowDragWithEvent:event];
}
@end

@implementation BlenderWindow

@synthesize systemCocoa = system_cocoa_;
@synthesize windowCocoa = window_cocoa_;
@synthesize draggedObjectType = dragged_object_type_;

- (instancetype)initWithSystemCocoa:(GHOST_SystemCocoa *)sysCocoa
                        windowCocoa:(GHOST_WindowCocoa *)winCocoa
                        contentRect:(NSRect)contentRect
                          styleMask:(NSWindowStyleMask)style
                            backing:(NSBackingStoreType)backingStoreType
                              defer:(BOOL)flag
{
  self = [super initWithContentRect:contentRect
                          styleMask:style
                            backing:backingStoreType
                              defer:flag];

  if (self) {
    system_cocoa_ = sysCocoa;
    window_cocoa_ = winCocoa;
  }

  return self;
}

- (BOOL)canBecomeKeyWindow
{
  /* Don't make other windows active when a dialog window is open. */
  return (window_cocoa_->isDialog() || !system_cocoa_->hasDialogWindow());
}

- (BOOL)canBecomeMainWindow
{
  return !window_cocoa_->isDialog();
}

- (void)fabricFullScreen:(id)sender
{
  [self toggleFullScreen:sender];
}

- (void)fabricClose:(id)sender
{
  /* Preserve Blender's save/close confirmation and recovery behavior. */
  system_cocoa_->handleWindowEvent(GHOST_kEventWindowClose, window_cocoa_);
}

/* The drag & drop dragging destination methods. */
- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender
{
  @autoreleasepool {
    NSPasteboard *draggingPBoard = sender.draggingPasteboard;
    if ([[draggingPBoard types] containsObject:NSPasteboardTypeTIFF]) {
      dragged_object_type_ = GHOST_kDragnDropTypeBitmap;
    }
    else if ([[draggingPBoard types] containsObject:NSPasteboardTypeFileURL]) {
      dragged_object_type_ = GHOST_kDragnDropTypeFilenames;
    }
    else if ([[draggingPBoard types] containsObject:NSPasteboardTypeString]) {
      dragged_object_type_ = GHOST_kDragnDropTypeString;
    }
    else {
      return NSDragOperationNone;
    }

    const NSPoint mouseLocation = sender.draggingLocation;
    window_cocoa_->setAcceptDragOperation(TRUE); /* Drag operation is accepted by default. */
    system_cocoa_->handleDraggingEvent(GHOST_kEventDraggingEntered,
                                       dragged_object_type_,
                                       window_cocoa_,
                                       mouseLocation.x,
                                       mouseLocation.y,
                                       nil);
  }
  return NSDragOperationCopy;
}

- (BOOL)wantsPeriodicDraggingUpdates
{
  return NO; /* No need to overflow blender event queue. Events shall be sent only on changes. */
}

- (NSDragOperation)draggingUpdated:(id<NSDraggingInfo>)sender
{
  const NSPoint mouseLocation = [sender draggingLocation];

  system_cocoa_->handleDraggingEvent(GHOST_kEventDraggingUpdated,
                                     dragged_object_type_,
                                     window_cocoa_,
                                     mouseLocation.x,
                                     mouseLocation.y,
                                     nil);
  return window_cocoa_->canAcceptDragOperation() ? NSDragOperationCopy : NSDragOperationNone;
}

- (void)draggingExited:(id<NSDraggingInfo>)sender
{
  system_cocoa_->handleDraggingEvent(
      GHOST_kEventDraggingExited, dragged_object_type_, window_cocoa_, 0, 0, nil);
  dragged_object_type_ = GHOST_kDragnDropTypeUnknown;
}

- (BOOL)prepareForDragOperation:(id<NSDraggingInfo>)sender
{
  if (window_cocoa_->canAcceptDragOperation()) {
    return YES;
  }
  return NO;
}

- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender
{
  @autoreleasepool {
    NSPasteboard *draggingPBoard = sender.draggingPasteboard;
    id data;

    switch (dragged_object_type_) {
      case GHOST_kDragnDropTypeBitmap: {
        if (![NSImage canInitWithPasteboard:draggingPBoard]) {
          return NO;
        }
        /* Caller must [release] the returned data in this case. */
        NSImage *droppedImg = [[NSImage alloc] initWithPasteboard:draggingPBoard];
        data = droppedImg;
        break;
      }
      case GHOST_kDragnDropTypeFilenames: {
        /* Request URLs from pasteboard, restricted to file URLs only. */
        NSArray<NSURL *> *urls = [draggingPBoard
            readObjectsForClasses:@[ [NSURL class] ]
                          options:@{NSPasteboardURLReadingFileURLsOnlyKey : @YES}];
        if (urls.count == 0) {
          return NO;
        }

        /* Turn the NSArray of NSURL into an NSArray of file path strings. */
        data = [urls valueForKey:@"path"];
        break;
      }
      case GHOST_kDragnDropTypeString:
        data = [draggingPBoard stringForType:NSPasteboardTypeString];
        break;
      default:
        return NO;
        break;
    }

    const NSPoint mouseLocation = sender.draggingLocation;
    system_cocoa_->handleDraggingEvent(GHOST_kEventDraggingDropDone,
                                       dragged_object_type_,
                                       window_cocoa_,
                                       mouseLocation.x,
                                       mouseLocation.y,
                                       (void *)data);
  }
  return YES;
}

@end

/* --------------------------------------------------------------------
 * Initialization / Finalization.
 */

GHOST_WindowCocoa::GHOST_WindowCocoa(GHOST_SystemCocoa *systemCocoa,
                                     const char *title,
                                     int32_t left,
                                     int32_t bottom,
                                     uint32_t width,
                                     uint32_t height,
                                     GHOST_TWindowState state,
                                     GHOST_TDrawingContextType type,
                                     const GHOST_ContextParams &context_params,
                                     bool is_dialog,
                                     GHOST_WindowCocoa *parent_window,
                                     const GHOST_GPUDevice &preferred_device)
    : GHOST_Window(width, height, state, context_params, false),
      window_(nil),
      window_view_(nil),
      metal_layer_(nil),
      system_cocoa_(systemCocoa),
      gesture_handler_(nil),
      custom_cursor_(nullptr),
      immediate_draw_(false),
      is_dialog_(is_dialog),
      preferred_device_(preferred_device)
{
  full_screen_ = false;

  @autoreleasepool {
    /* Create the window. */
    NSRect rect;
    rect.origin.x = left;
    rect.origin.y = bottom;
    rect.size.width = width;
    rect.size.height = height;

    const bool custom_popup = is_dialog || parent_window != nullptr;
    if (custom_popup) rect.size.height += 28;
    NSWindowStyleMask styleMask = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                  NSWindowStyleMaskResizable;
    if (!is_dialog) {
      styleMask |= NSWindowStyleMaskMiniaturizable;
    }

    if (custom_popup) {
      styleMask = NSWindowStyleMaskBorderless | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable;
    }
    window_ = [[BlenderWindow alloc] initWithSystemCocoa:systemCocoa
                                             windowCocoa:this
                                             contentRect:rect
                                               styleMask:styleMask
                                                 backing:NSBackingStoreBuffered
                                                   defer:NO];
    window_->fabricCustomPopup_ = custom_popup;
    /* By default, AppKit repositions the window in the context of the current "mainMonitor"
     * (the monitor which has focus), bypass this by forcing the window back into its correct
     * position. Since we use global screen coordinate indexed on the first, primary screen.
     */
    [window_ setFrameOrigin:NSMakePoint(left, bottom)];

    /* Forbid to resize the window below the blender defined minimum one. */
    const NSSize minSize = {320, 240};
    window_.contentMinSize = minSize;

    /* Create NSView inside the window. */
    id<MTLDevice> metalDevice = MTLCreateSystemDefaultDevice();

    GHOST_ASSERT(metalDevice != nullptr, "Failed to obtain default macOS Metal device.");

    metal_layer_ = GHOST_ContextMTL::createMetalLayer(metalDevice, context_params.vsync);

    /* For Blender to know if this window supports HDR. */
    hdr_info_.hdr_enabled = true;
    hdr_info_.wide_gamut_enabled = true;
    hdr_info_.sdr_white_level = 1.0f;

    window_view_ = [[BlenderWindowView alloc] initWithSystemCocoa:systemCocoa
                                                      windowCocoa:this
                                                            frame:rect];
    window_view_.wantsLayer = YES;
    window_view_.layer = metal_layer_;

    if (custom_popup) {
      NSView *container = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, width, height + 28)];
      container.wantsLayer = YES;
      container.layer.cornerRadius = 0;
      window_view_.frame = NSMakeRect(0, 0, width, height);
      window_view_.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
      [container addSubview:window_view_];
      FabricPopupTitlebar *bar = [[FabricPopupTitlebar alloc] initWithFrame:NSMakeRect(0, height, width, 28)];
      bar.autoresizingMask = NSViewWidthSizable | NSViewMinYMargin;
      NSButton *close = [[NSButton alloc] initWithFrame:NSMakeRect(width - 32, 0, 32, 28)];
      close.title = @"×";
      close.bordered = NO;
      close.font = [NSFont systemFontOfSize:19];
      close.target = window_;
      close.action = @selector(fabricClose:);
      close.accessibilityLabel = @"Close window";
      close.autoresizingMask = NSViewMinXMargin;
      [bar addSubview:close];
      [container addSubview:bar];
      window_.contentView = container;
      window_.opaque = YES;
      window_.hasShadow = YES;
      [close release];
      [bar release];
      [container release];
    }
    else {
      window_.contentView = window_view_;
    }
    window_.initialFirstResponder = window_view_;

    BlenderWindowDelegate *windowDelegate = [[BlenderWindowDelegate alloc]
        initWithSystemCocoa:systemCocoa
                windowCocoa:this];
    window_.delegate = windowDelegate;

    window_.acceptsMouseMovedEvents = YES;

    /* AppKit supplies the main window titlebar and traffic lights. */
    window_.titleVisibility = custom_popup ? NSWindowTitleHidden : NSWindowTitleVisible;
    window_.titlebarAppearsTransparent = NO;
    window_.movable = YES;
    if (state == GHOST_kWindowStateFullScreen && !getenv("FABRIC3D_TEST_WINDOW")) {
      setState(GHOST_kWindowStateFullScreen);
    }
    if (!custom_popup) fabric_startup_install(window_);
    [window_ makeKeyAndOrderFront:nil];

    updateDrawingSize();

    setDrawingContextType(type);
    updateDrawingContext();
    activateDrawingContext();

    setTitle(title);

    tablet_ = GHOST_TABLET_DATA_NONE;

    NSView *contentview = window_.contentView;
    contentview.allowedTouchTypes = (NSTouchTypeMaskDirect | NSTouchTypeMaskIndirect);

    [window_ registerForDraggedTypes:[NSArray arrayWithObjects:NSPasteboardTypeFileURL,
                                                               NSPasteboardTypeString,
                                                               NSPasteboardTypeTIFF,
                                                               nil]];

    if (is_dialog && parent_window) {
      [parent_window->getViewWindow() addChildWindow:window_ ordered:NSWindowAbove];
      window_.collectionBehavior = NSWindowCollectionBehaviorFullScreenAuxiliary;
    }
    else {
      window_.collectionBehavior = NSWindowCollectionBehaviorFullScreenPrimary;
    }

    setNativePixelSize();
    gesture_handler_ = [[GHOST_GestureHandlerCocoa alloc] initWithSystemCocoa:system_cocoa_
                                                                  windowCocoa:this
                                                                         view:window_.contentView];
  }
}

GHOST_WindowCocoa::~GHOST_WindowCocoa()
{
  @autoreleasepool {
    [gesture_handler_ release];
    gesture_handler_ = nil;

    if (custom_cursor_) {
      [custom_cursor_ release];
      custom_cursor_ = nil;
    }

    releaseNativeHandles();

    if (window_view_) {
      [window_view_ release];
      window_view_ = nil;
    }
    if (metal_layer_) {
      [metal_layer_ release];
      metal_layer_ = nil;
    }

    if (window_) {
      [window_ close];
    }

    /* Check for other blender opened windows and make the front-most key
     * NOTE: for some reason the closed window is still in the list. */
    NSArray *windowsList = [NSApp orderedWindows];
    for (int a = 0; a < [windowsList count]; a++) {
      if (window_ != (BlenderWindow *)[windowsList objectAtIndex:a]) {
        [[windowsList objectAtIndex:a] makeKeyWindow];
        break;
      }
    }
    window_ = nil;
  }
}

/* --------------------------------------------------------------------
 * Accessors.
 */

bool GHOST_WindowCocoa::getValid() const
{
  return GHOST_Window::getValid() && window_ != nullptr && window_view_ != nullptr;
}

void *GHOST_WindowCocoa::getOSWindow() const
{
  return (void *)window_;
}

void GHOST_WindowCocoa::setTitle(const char *title)
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::setTitle(): window invalid");

  @autoreleasepool {
    NSString *windowTitle = [[NSString alloc] initWithCString:title encoding:NSUTF8StringEncoding];
    window_.title = [windowTitle containsString:@"Fabric3D"] ? windowTitle :
        [@"Fabric3D — " stringByAppendingString:windowTitle];
    if (!window_->fabricCustomPopup_ && window_.titlebarAccessoryViewControllers.count == 0) {
      NSTitlebarAccessoryViewController *accessory = [[NSTitlebarAccessoryViewController alloc] init];
      NSImageView *logo = [[NSImageView alloc] initWithFrame:NSMakeRect(0, 0, 22, 22)];
      logo.image = NSApp.applicationIconImage;
      logo.imageScaling = NSImageScaleProportionallyUpOrDown;
      logo.toolTip = @"Fabric3D";
      accessory.view = logo;
      accessory.layoutAttribute = NSLayoutAttributeLeft;
      [window_ addTitlebarAccessoryViewController:accessory];
      [logo release];
      [accessory release];
    }

    for (NSView *view in window_.contentView.subviews) {
      if ([view isKindOfClass:[FabricPopupTitlebar class]]) view.needsDisplay = YES;
    }
    [windowTitle release];
  }
}

std::string GHOST_WindowCocoa::getTitle() const
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::getTitle(): window invalid");

  std::string title;
  @autoreleasepool {
    NSString *windowTitle = window_.title;
    if (windowTitle != nil) {
      title = windowTitle.UTF8String;
    }
  }
  return title;
}

void GHOST_WindowCocoa::setPath(const char *filepath)
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::setAssociatedFile(): window invalid");

  @autoreleasepool {
    NSString *associatedFileName = [[[NSString alloc] initWithCString:filepath
                                                             encoding:NSUTF8StringEncoding]
        autorelease];

    window_.representedFilename = associatedFileName;
  }
}

GHOST_TSuccess GHOST_WindowCocoa::applyWindowDecorationStyle()
{
  @autoreleasepool {
    if (window_decoration_style_flags_ & GHOST_kDecorationColoredTitleBar) {
      const float *background_color = window_decoration_style_settings_.colored_titlebar_bg_color;

      /* Title-bar background color. */
      window_.backgroundColor = [NSColor colorWithRed:background_color[0]
                                                green:background_color[1]
                                                 blue:background_color[2]
                                                alpha:1.0];

      /* Title-bar foreground color.
       * Use the value component of the title-bar background's HSV representation to determine
       * whether we should use the macOS dark or light title-bar text appearance. With values below
       * 0.5 considered as dark themes, and values above 0.5 considered as light themes.
       */
      const float hsv_v = MAX(background_color[0], MAX(background_color[1], background_color[2]));

      const NSAppearanceName win_appearance = hsv_v > 0.5 ? NSAppearanceNameVibrantLight :
                                                            NSAppearanceNameVibrantDark;

      window_.appearance = [NSAppearance appearanceNamed:win_appearance];
      window_.titlebarAppearsTransparent = YES;
    }
    else {
      window_.titlebarAppearsTransparent = NO;
    }
  }
  return GHOST_kSuccess;
}

void GHOST_WindowCocoa::getWindowBounds(GHOST_Rect &bounds) const
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::getWindowBounds(): window invalid");

  @autoreleasepool {
    /* All coordinates are based off the primary screen. */
    const NSRect screenFrame = [getPrimaryScreen() visibleFrame];
    const NSRect windowFrame = window_.frame;

    /* Flip the Y axis, from bottom left coordinate to top left, which is the expected coordinate
     * return format for GHOST, even though the Window Manager later reflips it to bottom-left
     * this is the expected coordinate system for all GHOST backends
     */

    const int32_t screenMaxY = screenFrame.origin.y + screenFrame.size.height;

    /* Flip the coordinates vertically from a bottom-left origin to a top-left origin,
     * as expected by GHOST. */
    bounds.b_ = screenMaxY - windowFrame.origin.y;
    bounds.t_ = screenMaxY - windowFrame.origin.y - windowFrame.size.height;

    bounds.l_ = windowFrame.origin.x;
    bounds.r_ = windowFrame.origin.x + windowFrame.size.width;
  }
}

void GHOST_WindowCocoa::getClientBounds(GHOST_Rect &bounds) const
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::getClientBounds(): window invalid");

  @autoreleasepool {
    /* All coordinates are based off the primary screen. */
    const NSRect screenFrame = [getPrimaryScreen() visibleFrame];
    /* Screen Content Rectangle (excluding Menu Bar and Dock). */
    const NSRect screenContentRect = [NSWindow contentRectForFrameRect:screenFrame
                                                             styleMask:[window_ styleMask]];

    const NSRect windowFrame = window_.frame;
    /* Window Content Rectangle (excluding Titlebar and borders) */
    const NSRect windowContentRect = window_->fabricCustomPopup_ ?
        [window_ convertRectToScreen:[window_view_ convertRect:window_view_.bounds toView:nil]] :
        [window_ contentRectForFrameRect:windowFrame];

    const int32_t screenMaxY = screenContentRect.origin.y + screenContentRect.size.height;

    /* Flip the coordinates vertically from a bottom-left origin to a top-left origin,
     * as expected by GHOST. */
    bounds.b_ = screenMaxY - windowContentRect.origin.y;
    bounds.t_ = screenMaxY - windowContentRect.origin.y - windowContentRect.size.height;

    bounds.l_ = windowContentRect.origin.x;
    bounds.r_ = windowContentRect.origin.x + windowContentRect.size.width;
  }
}

GHOST_TSuccess GHOST_WindowCocoa::setClientWidth(uint32_t width)
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::setClientWidth(): window invalid");

  @autoreleasepool {
    GHOST_Rect cBnds;
    getClientBounds(cBnds);

    if ((uint32_t(cBnds.getWidth())) != width) {
      const NSSize size = {(CGFloat)width, (CGFloat)cBnds.getHeight() + (window_->fabricCustomPopup_ ? 28 : 0)};
      [window_ setContentSize:size];
    }
  }
  return GHOST_kSuccess;
}

GHOST_TSuccess GHOST_WindowCocoa::setClientHeight(uint32_t height)
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::setClientHeight(): window invalid");

  @autoreleasepool {
    GHOST_Rect cBnds;
    getClientBounds(cBnds);

    if ((uint32_t(cBnds.getHeight())) != height) {
      const NSSize size = {(CGFloat)cBnds.getWidth(), (CGFloat)height + (window_->fabricCustomPopup_ ? 28 : 0)};
      [window_ setContentSize:size];
    }
  }
  return GHOST_kSuccess;
}

GHOST_TSuccess GHOST_WindowCocoa::setClientSize(uint32_t width, uint32_t height)
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::setClientSize(): window invalid");

  @autoreleasepool {
    GHOST_Rect cBnds;
    getClientBounds(cBnds);
    if (((uint32_t(cBnds.getWidth())) != width) || ((uint32_t(cBnds.getHeight())) != height)) {
      const NSSize size = {(CGFloat)width, (CGFloat)height + (window_->fabricCustomPopup_ ? 28 : 0)};
      [window_ setContentSize:size];
    }
  }
  return GHOST_kSuccess;
}

GHOST_TWindowState GHOST_WindowCocoa::getState() const
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::getState(): window invalid");

  @autoreleasepool {
    NSUInteger masks = window_.styleMask;

    if (masks & NSWindowStyleMaskFullScreen) {
      /* Lion style full-screen. */
      if (!immediate_draw_) {
        return GHOST_kWindowStateFullScreen;
      }
      return GHOST_kWindowStateNormal;
    }
    if (window_.isMiniaturized) {
      return GHOST_kWindowStateMinimized;
    }
    if (window_.isZoomed) {
      return GHOST_kWindowStateMaximized;
    }
    if (immediate_draw_) {
      return GHOST_kWindowStateFullScreen;
    }
    return GHOST_kWindowStateNormal;
  }
}

void GHOST_WindowCocoa::screenToClient(int32_t inX,
                                       int32_t inY,
                                       int32_t &outX,
                                       int32_t &outY) const
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::screenToClient(): window invalid");

  screenToClientIntern(inX, inY, outX, outY);

  /* switch y to match ghost convention */
  GHOST_Rect cBnds;
  getClientBounds(cBnds);
  outY = (cBnds.getHeight() - 1) - outY;
}

void GHOST_WindowCocoa::clientToScreen(int32_t inX,
                                       int32_t inY,
                                       int32_t &outX,
                                       int32_t &outY) const
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::clientToScreen(): window invalid");

  /* switch y to match ghost convention */
  GHOST_Rect cBnds;
  getClientBounds(cBnds);
  inY = (cBnds.getHeight() - 1) - inY;

  clientToScreenIntern(inX, inY, outX, outY);
}

void GHOST_WindowCocoa::screenToClientIntern(int32_t inX,
                                             int32_t inY,
                                             int32_t &outX,
                                             int32_t &outY) const
{
  NSRect screenCoord;
  screenCoord.origin = {(CGFloat)inX, (CGFloat)inY};

  const NSRect baseCoord = [window_ convertRectFromScreen:screenCoord];

  outX = baseCoord.origin.x;
  outY = baseCoord.origin.y;
}

void GHOST_WindowCocoa::clientToScreenIntern(int32_t inX,
                                             int32_t inY,
                                             int32_t &outX,
                                             int32_t &outY) const
{
  NSRect baseCoord;
  baseCoord.origin = {(CGFloat)inX, (CGFloat)inY};

  const NSRect screenCoord = [window_ convertRectToScreen:baseCoord];

  outX = screenCoord.origin.x;
  outY = screenCoord.origin.y;
}

NSScreen *GHOST_WindowCocoa::getScreen() const
{
  return window_.screen;
}

NSScreen *GHOST_WindowCocoa::getPrimaryScreen()
{
  /* The first element of the screens array is guaranteed to be the primary screen by AppKit. */
  return [[NSScreen screens] firstObject];
}

/* called for event, when window leaves monitor to another */
void GHOST_WindowCocoa::setNativePixelSize()
{
  GHOST_Rect rect;
  getClientBounds(rect);

  native_pixel_size_ = float(metal_layer_.drawableSize.width) / float(rect.getWidth());
}

/**
 * \note Full-screen switch is not actual full-screen with display capture.
 * As this capture removes all OS X window manager features.
 *
 * Instead, the menu bar and the dock are hidden, and the window is made border-less and enlarged.
 * Thus, process switch, exposé, spaces, ... still work in full-screen mode.
 */
GHOST_TSuccess GHOST_WindowCocoa::setState(GHOST_TWindowState state)
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::setState(): window invalid");

  @autoreleasepool {
    switch (state) {
      case GHOST_kWindowStateMinimized:
        [window_ miniaturize:nil];
        break;
      case GHOST_kWindowStateMaximized:
        [window_ zoom:nil];
        break;

      case GHOST_kWindowStateFullScreen: {
        const NSUInteger masks = window_.styleMask;

        if (!(masks & NSWindowStyleMaskFullScreen)) {
          [window_ toggleFullScreen:nil];
        }
        break;
      }
      case GHOST_kWindowStateNormal:
      default:
        @autoreleasepool {
          const NSUInteger masks = window_.styleMask;

          if (masks & NSWindowStyleMaskFullScreen) {
            /* Lion style full-screen. */
            [window_ toggleFullScreen:nil];
          }
          else if (window_.isMiniaturized) {
            [window_ deminiaturize:nil];
          }
          else if (window_.isZoomed) {
            [window_ zoom:nil];
          }
        }
        break;
    }
  }
  return GHOST_kSuccess;
}

GHOST_TSuccess GHOST_WindowCocoa::setModifiedState(bool is_unsaved_changes)
{
  @autoreleasepool {
    window_.documentEdited = is_unsaved_changes;
  }
  return GHOST_Window::setModifiedState(is_unsaved_changes);
}

GHOST_TSuccess GHOST_WindowCocoa::setOrder(GHOST_TWindowOrder order)
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::setOrder(): window invalid");

  @autoreleasepool {
    if (order == GHOST_kWindowOrderTop) {
      [NSApp activateIgnoringOtherApps:YES];
      [window_ makeKeyAndOrderFront:nil];
    }
    else {
      NSArray *windowsList;

      [window_ orderBack:nil];

      /* Check for other blender opened windows and make the front-most key. */
      windowsList = [NSApp orderedWindows];
      if (windowsList.count) {
        [[windowsList objectAtIndex:0] makeKeyAndOrderFront:nil];
      }
    }
  }
  return GHOST_kSuccess;
}

/* --------------------------------------------------------------------
 * Drawing context.
 */

void GHOST_WindowCocoa::updateDrawingSize()
{
  NSSize viewSize = window_view_.bounds.size;
  NSSize backingSize = viewSize;

  if (system_cocoa_->native_pixel_) {
    backingSize = [window_view_ convertSizeToBacking:viewSize];
  }

  CAMetalLayer *metalLayer = (CAMetalLayer *)window_view_.layer;

  metalLayer.contentsScale = backingSize.height / viewSize.height;
  metalLayer.drawableSize = NSSizeToCGSize(backingSize);
}

GHOST_Context *GHOST_WindowCocoa::newDrawingContext(GHOST_TDrawingContextType type)
{
  switch (type) {
#ifdef WITH_VULKAN_BACKEND
    case GHOST_kDrawingContextTypeVulkan: {
      GHOST_Context *context = new GHOST_ContextVK(
          want_context_params_, metal_layer_, 1, 1, preferred_device_, &hdr_info_);
      if (context->initializeDrawingContext()) {
        return context;
      }
      delete context;
      return nullptr;
    }
#endif

    case GHOST_kDrawingContextTypeMetal: {
      GHOST_Context *context = new GHOST_ContextMTL(
          want_context_params_, window_view_, metal_layer_);
      if (context->initializeDrawingContext()) {
        return context;
      }
      delete context;
      return nullptr;
    }

    default:
      /* Unsupported backend. */
      return nullptr;
  }
}

/* --------------------------------------------------------------------
 * Invalidate.
 */

GHOST_TSuccess GHOST_WindowCocoa::invalidate()
{
  GHOST_ASSERT(getValid(), "GHOST_WindowCocoa::invalidate(): window invalid");

  @autoreleasepool {
    window_view_.needsDisplay = YES;
  }
  return GHOST_kSuccess;
}

/* --------------------------------------------------------------------
 * Progress bar.
 */

GHOST_TSuccess GHOST_WindowCocoa::setProgressBar(float progress)
{
  @autoreleasepool {
    if ((progress >= 0.0) && (progress <= 1.0)) {
      NSImage *dockIcon = [[NSImage alloc] initWithSize:NSMakeSize(128, 128)];

      [dockIcon lockFocus];

      [[NSImage imageNamed:@"NSApplicationIcon"] drawAtPoint:NSZeroPoint
                                                    fromRect:NSZeroRect
                                                   operation:NSCompositingOperationSourceOver
                                                    fraction:1.0];

      NSRect progressRect = {{8, 8}, {112, 14}};
      NSBezierPath *progressPath;

      /* Draw white track. */
      [[[NSColor whiteColor] colorWithAlphaComponent:0.6] setFill];
      progressPath = [NSBezierPath bezierPathWithRoundedRect:progressRect xRadius:7 yRadius:7];
      [progressPath fill];

      /* Black progress fill. */
      [[[NSColor blackColor] colorWithAlphaComponent:0.7] setFill];
      progressRect = NSInsetRect(progressRect, 2, 2);
      progressRect.size.width *= progress;
      progressPath = [NSBezierPath bezierPathWithRoundedRect:progressRect xRadius:5 yRadius:5];
      [progressPath fill];

      [dockIcon unlockFocus];
      [NSApp setApplicationIconImage:dockIcon];
      [dockIcon release];

      progress_bar_visible_ = true;
    }
  }
  return GHOST_kSuccess;
}

GHOST_TSuccess GHOST_WindowCocoa::endProgressBar()
{
  if (!progress_bar_visible_) {
    return GHOST_kFailure;
  }
  progress_bar_visible_ = false;

  /* Reset application icon to remove the progress bar. */
  @autoreleasepool {
    NSImage *dockIcon = [[NSImage alloc] initWithSize:NSMakeSize(128, 128)];
    [dockIcon lockFocus];
    [[NSImage imageNamed:@"NSApplicationIcon"] drawAtPoint:NSZeroPoint
                                                  fromRect:NSZeroRect
                                                 operation:NSCompositingOperationSourceOver
                                                  fraction:1.0];
    [dockIcon unlockFocus];
    [NSApp setApplicationIconImage:dockIcon];
    [dockIcon release];
  }
  return GHOST_kSuccess;
}

/* --------------------------------------------------------------------
 * Cursor handling.
 */

/* busyButClickableCursor is an undocumented NSCursor API, but
 * has been in use since at least OS X 10.4 and through 10.9. */
@interface NSCursor (Undocumented)
+ (NSCursor *)busyButClickableCursor;
@end

NSCursor *GHOST_WindowCocoa::getStandardCursor(GHOST_TStandardCursor shape) const
{
  @autoreleasepool {
    switch (shape) {
      case GHOST_kStandardCursorCustom:
        if (custom_cursor_) {
          return custom_cursor_;
        }
        else {
          return nullptr;
        }
      case GHOST_kStandardCursorDestroy:
        return [NSCursor disappearingItemCursor];
      case GHOST_kStandardCursorText:
        return [NSCursor IBeamCursor];
      case GHOST_kStandardCursorCrosshair:
        return [NSCursor crosshairCursor];
      case GHOST_kStandardCursorUpDown:
        return [NSCursor resizeUpDownCursor];
      case GHOST_kStandardCursorLeftRight:
        return [NSCursor resizeLeftRightCursor];
      case GHOST_kStandardCursorTopSide:
        return [NSCursor resizeUpCursor];
      case GHOST_kStandardCursorBottomSide:
        return [NSCursor resizeDownCursor];
      case GHOST_kStandardCursorLeftSide:
        return [NSCursor resizeLeftCursor];
      case GHOST_kStandardCursorRightSide:
        return [NSCursor resizeRightCursor];
      case GHOST_kStandardCursorCopy:
        return [NSCursor dragCopyCursor];
      case GHOST_kStandardCursorStop:
        return [NSCursor operationNotAllowedCursor];
      case GHOST_kStandardCursorMove:
        return [NSCursor openHandCursor];
      case GHOST_kStandardCursorHandOpen:
        return [NSCursor openHandCursor];
      case GHOST_kStandardCursorHandClosed:
        return [NSCursor closedHandCursor];
      case GHOST_kStandardCursorHandPoint:
        return [NSCursor pointingHandCursor];
      case GHOST_kStandardCursorDefault:
        return [NSCursor arrowCursor];
      case GHOST_kStandardCursorWait:
        if ([NSCursor respondsToSelector:@selector(busyButClickableCursor)]) {
          return [NSCursor busyButClickableCursor];
        }
        return nullptr;
      default:
        return nullptr;
    }
  }
}

void GHOST_WindowCocoa::loadCursor(bool visible, GHOST_TStandardCursor shape) const
{
  static bool systemCursorVisible = true;

  @autoreleasepool {
    if (visible != systemCursorVisible) {
      if (visible) {
        [NSCursor unhide];
        systemCursorVisible = true;
      }
      else {
        [NSCursor hide];
        systemCursorVisible = false;
      }
    }

    NSCursor *cursor = getStandardCursor(shape);
    if (cursor == nullptr) {
      cursor = getStandardCursor(GHOST_kStandardCursorDefault);
    }

    [cursor set];
  }
}

bool GHOST_WindowCocoa::isDialog() const
{
  return is_dialog_;
}

GHOST_TSuccess GHOST_WindowCocoa::setWindowCursorVisibility(bool visible)
{
  @autoreleasepool {
    if (window_.isVisible) {
      loadCursor(visible, getCursorShape());
    }
  }
  return GHOST_kSuccess;
}

GHOST_TSuccess GHOST_WindowCocoa::setWindowCursorGrab(GHOST_TGrabCursorMode mode)
{
  @autoreleasepool {
    if (mode != GHOST_kGrabDisable) {
      /* No need to perform grab without warp as it is always enabled in OS X. */
      if (mode != GHOST_kGrabNormal) {
        @autoreleasepool {
          system_cocoa_->getCursorPosition(cursor_grab_init_pos_[0], cursor_grab_init_pos_[1]);
          setCursorGrabAccum(0, 0);

          if (mode == GHOST_kGrabHide) {
            setWindowCursorVisibility(false);
          }

          /* Make window key if it wasn't to get the mouse move events. */
          [window_ makeKeyWindow];
        }
      }
    }
    else {
      if (cursor_grab_ == GHOST_kGrabHide) {
        system_cocoa_->setCursorPosition(cursor_grab_init_pos_[0], cursor_grab_init_pos_[1]);
        setWindowCursorVisibility(true);
      }

      /* Almost works without but important otherwise the mouse GHOST location
       * can be incorrect on exit. */
      setCursorGrabAccum(0, 0);
      cursor_grab_bounds_.l_ = cursor_grab_bounds_.r_ = -1; /* disable */
    }
  }
  return GHOST_kSuccess;
}

GHOST_TSuccess GHOST_WindowCocoa::setWindowCursorShape(GHOST_TStandardCursor shape)
{
  @autoreleasepool {
    if (window_.isVisible) {
      loadCursor(getCursorVisibility(), shape);
    }
  }
  return GHOST_kSuccess;
}

GHOST_TSuccess GHOST_WindowCocoa::hasCursorShape(GHOST_TStandardCursor shape)
{
  @autoreleasepool {
    GHOST_TSuccess success = (getStandardCursor(shape)) ? GHOST_kSuccess : GHOST_kFailure;
    return success;
  }
}

/**
 * Invert the colors of an RGBA byte buffer in-place.
 */
static void cursor_bitmap_rgba_invert(uint32_t *buffer, const int size[2])
{
  for (int i = 0; i < size[1]; ++i) {
    for (int j = 0; j < size[0]; ++j) {
      buffer[(i * size[0]) + j] = buffer[(i * size[0]) + j] ^ 0x00FFFFFF;
    }
  }
}

GHOST_TSuccess GHOST_WindowCocoa::setWindowCustomCursorShape(const uint8_t *bitmap,
                                                             const uint8_t * /*mask*/,
                                                             const int size[2],
                                                             const int hot_spot[2],
                                                             const bool can_invert_color)
{
  @autoreleasepool {
    if (custom_cursor_) {
      [custom_cursor_ release];
      custom_cursor_ = nil;
    }

    if (can_invert_color) {
      /* Flip white cursor with black outline to black cursor with
       * white outline to match macOS platform conventions. */
      cursor_bitmap_rgba_invert((uint32_t *)bitmap, size);
    }

    NSBitmapImageRep *cursorImageRep = [[NSBitmapImageRep alloc]
        initWithBitmapDataPlanes:(unsigned char **)&bitmap
                      pixelsWide:size[0]
                      pixelsHigh:size[1]
                   bitsPerSample:8
                 samplesPerPixel:4
                        hasAlpha:YES
                        isPlanar:NO
                  colorSpaceName:NSDeviceRGBColorSpace
                     bytesPerRow:(size[0] * 4)
                    bitsPerPixel:32];

    /* The bitmap is already at HiDPI pixel resolution. NSImage/NSCursor work in points,
     * so set the NSImage's logical size to `pixels / backingScaleFactor` to prevent
     * AppKit from upscaling the cursor on Hi-DPI displays.
     *
     * Build the NSImage from a CGImage with size NSZeroSize so it initially adopts the
     * pixel dimensions, then shrink with `setSize:` to declare the logical point size. */
    const CGFloat scale = [window_ backingScaleFactor];
    const NSSize imSize = {(CGFloat)size[0] / scale, (CGFloat)size[1] / scale};
    CGImageRef cgImage = [cursorImageRep CGImage];
    NSImage *cursorImage = [[NSImage alloc] initWithCGImage:cgImage size:NSZeroSize];
    [cursorImage setSize:imSize];

    const NSPoint hotSpotPoint = {(CGFloat)hot_spot[0] / scale, (CGFloat)hot_spot[1] / scale};

    /* Foreground and background color parameter is not handled for now (10.6). */
    custom_cursor_ = [[NSCursor alloc] initWithImage:cursorImage hotSpot:hotSpotPoint];

    [cursorImageRep release];
    [cursorImage release];

    if (window_.isVisible) {
      loadCursor(getCursorVisibility(), GHOST_kStandardCursorCustom);
    }
  }
  return GHOST_kSuccess;
}

#ifdef WITH_INPUT_IME
void GHOST_WindowCocoa::beginIME(int32_t x, int32_t y, int32_t w, int32_t h, bool completed)
{
  [window_view_ beginIME:x y:y w:w h:h completed:completed];
}

void GHOST_WindowCocoa::endIME()
{
  [window_view_ endIME];
}
#endif /* WITH_INPUT_IME */


extern "C" void GHOST_FabricTitlebarSetControls(void *handle, const float *spans, int count, float height)
{
  auto *ghost = static_cast<GHOST_WindowCocoa *>(handle);
  BlenderWindow *window = ghost ? ghost->getViewWindow() : nil;
  /* Embedded titlebar buttons publish CSS hit spans. An empty fallback header
   * redraw must not erase them and turn mode/window buttons into drag handles. */
  if (window && window->fabricWebView_) return;
  if (window) {
    const CGFloat scale = window.backingScaleFactor;
    window->fabricTitlebarHeight_ = height / scale;
    window.movable = YES;
    int index = 0;
    for (NSView *view in window.contentView.subviews) {
      if ([view isKindOfClass:[NSButton class]]) {
        [view setFrame:NSMakeRect(window.contentView.bounds.size.width - 114 + index * 36,
            window.contentView.bounds.size.height - window->fabricTitlebarHeight_,
            36, window->fabricTitlebarHeight_)];
        index++;
      }
    }
    window->fabricTitlebarControls_.clear();
    for (int i = 0; i < count; i++) {
      window->fabricTitlebarControls_.emplace_back(spans[i * 2] / scale,
                                                  spans[i * 2 + 1] / scale);
    }
  }
}


@interface FabricEmbeddedWebView : WKWebView {
 @public
  std::vector<NSRect> fabricRegions_;
  BOOL fabricWholeSurface_;
}
@end
@implementation FabricEmbeddedWebView
- (BOOL)performKeyEquivalent:(NSEvent *)event
{
  const NSEventModifierFlags modifiers = event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask;
  NSResponder *responder = self.window.firstResponder;
  const BOOL focused = [responder isKindOfClass:[NSView class]] &&
      [(NSView *)responder isDescendantOf:self];
  NSString *key = [event charactersIgnoringModifiers].lowercaseString;
  const NSEventModifierFlags editingModifiers = modifiers &
      (NSEventModifierFlagCommand | NSEventModifierFlagControl |
       NSEventModifierFlagOption | NSEventModifierFlagShift);
  if (focused && (editingModifiers == NSEventModifierFlagCommand ||
                  editingModifiers == NSEventModifierFlagControl) && [key isEqual:@"c"]) {
    return [NSApp sendAction:@selector(copy:) to:nil from:self];
  }
  if (focused && editingModifiers == NSEventModifierFlagCommand && [key isEqual:@"a"]) {
    return [NSApp sendAction:@selector(selectAll:) to:nil from:self];
  }
  if (focused && editingModifiers == NSEventModifierFlagCommand && [key isEqual:@"x"]) {
    return [NSApp sendAction:@selector(cut:) to:nil from:self];
  }
  if (focused && modifiers == NSEventModifierFlagCommand &&
      [[event charactersIgnoringModifiers].lowercaseString isEqual:@"v"]) {
    [self evaluateJavaScript:@"!!(window.__fabricPasteClipboard && window.__fabricPasteClipboard())"
          completionHandler:^(id handled, NSError *error) {
      if (error || ![handled boolValue]) [NSApp sendAction:@selector(paste:) to:nil from:self];
    }];
    return YES;
  }
  return [super performKeyEquivalent:event];
}
- (NSView *)hitTest:(NSPoint)point
{
  // Native menus own outside clicks too, so Blender can dismiss them.
  if (((BlenderWindow *)self.window)->fabricNativeModal_) return nil;
  NSPoint local = [self convertPoint:point fromView:self.superview];
  const NSPoint css = NSMakePoint(local.x, self.isFlipped ? local.y : self.bounds.size.height-local.y);
  for (const NSRect &rect : ((BlenderWindow *)self.window)->fabricNativePopups_)
    if (NSPointInRect(css, rect)) return nil;
  if (fabricWholeSurface_) return [super hitTest:point];
  for (const NSRect &rect : fabricRegions_) if (NSPointInRect(css,rect)) return [super hitTest:point];
  return nil;
}
@end

static std::deque<std::string> fabric_web_requests;
static BlenderWindow *fabric_web_window = nil;
static bool fabric_close_pending = false;
static NSMutableArray<NSWindow *> *fabric_close_windows = nil;

extern "C" void GHOST_FabricClosePending(bool pending)
{
  if (pending) {
    if (fabric_close_pending) return;
    fabric_close_pending = true;
    /* Keep the application/event loop alive for the final atomic save, while
     * removing all its windows from the user's workspace immediately. */
    fabric_close_windows = [[NSMutableArray alloc] init];
    for (NSWindow *window in NSApp.windows) {
      if (window.visible) {
        [fabric_close_windows addObject:window];
        [window orderOut:nil];
      }
    }
    [NSApp hide:nil];
  }
  else {
    fabric_close_pending = false;
    [NSApp unhide:nil];
    for (NSWindow *window in fabric_close_windows) {
      if ([NSApp.windows containsObject:window]) [window orderFront:nil];
    }
    [fabric_close_windows release];
    fabric_close_windows = nil;
    if (fabric_web_window) [fabric_web_window makeKeyAndOrderFront:nil];
  }
}

extern "C" bool GHOST_FabricWebOwnsPointer(void *handle)
{
  auto *ghost = static_cast<GHOST_WindowCocoa *>(handle);
  BlenderWindow *window = ghost ? ghost->getViewWindow() : nil;
  if (!window || window != fabric_web_window || !window->fabricWebView_) return false;
  FabricEmbeddedWebView *web = (FabricEmbeddedWebView *)window->fabricWebView_;
  NSPoint local = [web convertPoint:window.mouseLocationOutsideOfEventStream fromView:nil];
  NSPoint css = NSMakePoint(local.x, web.isFlipped ? local.y : web.bounds.size.height-local.y);
  if (window->fabricNativeModal_) return false;
  for (const NSRect &rect : window->fabricNativePopups_)
    if (NSPointInRect(css, rect)) return false;
  if (window->fabricSimple_) return true;
  for (const NSRect &rect : web->fabricRegions_)
    if (NSPointInRect(css, rect)) return true;
  return false;
}

extern "C" void GHOST_FabricNativeInteraction(void *handle)
{
  BlenderWindow *window = (BlenderWindow *)handle;
  if (!window || window != fabric_web_window || !window->fabricWebView_) return;
  [window->fabricWebView_ evaluateJavaScript:@"window.__fabricNativeInteraction && window.__fabricNativeInteraction()"
                        completionHandler:nil];
}

static void fabric_web_frame()
{
  BlenderWindow *window = fabric_web_window;
  if (!window || !window->fabricWebView_) return;
  NSRect bounds = window.contentView.bounds;
  window->fabricWebView_.frame = bounds;
  ((FabricEmbeddedWebView *)window->fabricWebView_)->fabricWholeSurface_ = window->fabricSimple_;
  /* The shared renderer clears its unused surface in Blender mode. A CALayer
   * mask uses a different coordinate system from WebKit on Retina displays;
   * masking the whole web view hid the chat and exposed the obsolete header. */
  window->fabricWebView_.layer.mask = nil;
  NSString *script = [NSString stringWithFormat:@"window.__fabricSetMode && window.__fabricSetMode(%@,%g)",
      window->fabricSimple_ ? @"true" : @"false", bounds.size.height];
  [window->fabricWebView_ evaluateJavaScript:script completionHandler:nil];
}

static NSDictionary *fabric_clipboard_image(NSData *data, NSString *name)
{
  if (!data.length || data.length > 50000000) return nil;
  CGImageSourceRef source = CGImageSourceCreateWithData((CFDataRef)data, nullptr);
  if (!source) return nil;
  NSDictionary *options = @{
    (NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
    (NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
    (NSString *)kCGImageSourceThumbnailMaxPixelSize: @2048,
    (NSString *)kCGImageSourceShouldCacheImmediately: @YES};
  CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (CFDictionaryRef)options);
  CFRelease(source);
  if (!image) return nil;
  NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithCGImage:image];
  CGImageRelease(image);
  NSData *encoded = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
  NSString *mime = @"image/png", *extension = @"png";
  if (encoded.length > 5000000) {
    encoded = [bitmap representationUsingType:NSBitmapImageFileTypeJPEG
        properties:@{NSImageCompressionFactor: @0.85}];
    mime = @"image/jpeg"; extension = @"jpg";
  }
  [bitmap release];
  if (!encoded.length || encoded.length > 5000000) return nil;
  NSString *base = name.length ? name.lastPathComponent.stringByDeletingPathExtension :
      [@"Pasted image " stringByAppendingString:NSUUID.UUID.UUIDString];
  return @{@"name": [base stringByAppendingPathExtension:extension], @"mime": mime,
           @"data": [encoded base64EncodedStringWithOptions:0]};
}

static NSDictionary *fabric_clipboard_contents()
{
  NSPasteboard *pasteboard = NSPasteboard.generalPasteboard;
  NSMutableArray *images = [NSMutableArray array];
  NSString *type = [pasteboard availableTypeFromArray:@[NSPasteboardTypePNG, NSPasteboardTypeTIFF]];
  if (type) {
    NSDictionary *image = fabric_clipboard_image([pasteboard dataForType:type], nil);
    if (image) [images addObject:image];
  }
  else {
    NSArray<NSURL *> *urls = [pasteboard readObjectsForClasses:@[[NSURL class]] options:@{
        NSPasteboardURLReadingFileURLsOnlyKey: @YES,
        NSPasteboardURLReadingContentsConformToTypesKey: @[@"public.image"]}];
    for (NSURL *url in urls) {
      if (images.count == 6) break;
      NSNumber *size = nil;
      [url getResourceValue:&size forKey:NSURLFileSizeKey error:nil];
      if (!size || size.unsignedLongLongValue > 50000000) continue;
      NSDictionary *image = fabric_clipboard_image([NSData dataWithContentsOfURL:url],url.lastPathComponent);
      if (image) [images addObject:image];
    }
  }
  return @{@"images": images, @"text": [pasteboard stringForType:NSPasteboardTypeString] ?: @""};
}

@interface FabricEmbeddedBridge : NSObject <WKScriptMessageHandler, WKUIDelegate, WKNavigationDelegate>
@end
@implementation FabricEmbeddedBridge
- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation
     withError:(NSError *)error
{
  fabric_startup_finish(webView.window);
}
- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation
     withError:(NSError *)error
{
  fabric_startup_finish(webView.window);
}
- (void)parentFrameChanged:(NSNotification *)notification { fabric_web_frame(); }
- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation
{
  BlenderWindow *window = (BlenderWindow *)webView.window;
  window->fabricChatLayout_.clear();
  fabric_web_frame();
  window.systemCocoa->handleWindowEvent(GHOST_kEventWindowUpdate, window.windowCocoa);
}
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
 decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler
{
  NSURL *url = action.request.URL;
  const BOOL local = [url.scheme isEqual:@"http"] && [url.host isEqual:@"127.0.0.1"] &&
                     url.port.integerValue == ((BlenderWindow *)webView.window)->fabricWebPort_;
  if (!local && action.navigationType == WKNavigationTypeLinkActivated &&
      ([@"https" isEqual:url.scheme] || [@"http" isEqual:url.scheme])) {
    [[NSWorkspace sharedWorkspace] openURL:url];
  }
  decisionHandler(local ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message
{
  if (![message.body isKindOfClass:[NSString class]]) return;
  NSData *data = [(NSString *)message.body dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *request = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
  if ([request[@"command"] isEqual:@"startup_mark"] &&
      [request[@"args"][@"name"] isEqual:@"splash"]) {
    fabric_startup_finish(message.webView.window);
  }
  if ([request[@"command"] isEqual:@"fabric_clipboard_read"]) {
    NSDictionary *reply = @{@"id": request[@"id"], @"result": fabric_clipboard_contents()};
    NSData *encoded = [NSJSONSerialization dataWithJSONObject:reply options:0 error:nil];
    NSString *json = [[NSString alloc] initWithData:encoded encoding:NSUTF8StringEncoding];
    [message.webView evaluateJavaScript:[@"window.__fabricDeliver(" stringByAppendingFormat:@"%@)",json] completionHandler:nil];
    [json release];
    return;
  }
  if ([request[@"command"] isEqual:@"fabric_ui_regions"]) {
    FabricEmbeddedWebView *web = (FabricEmbeddedWebView *)fabric_web_window->fabricWebView_;
    web->fabricRegions_.clear();
    web->fabricWholeSurface_ = fabric_web_window->fabricSimple_ || [request[@"args"][@"modal"] boolValue];
    web.layer.mask = nil;
    for (NSArray *values in request[@"args"][@"regions"]) {
      NSRect css = NSMakeRect([values[0] doubleValue],[values[1] doubleValue],[values[2] doubleValue],[values[3] doubleValue]);
      web->fabricRegions_.push_back(css);
    }
    return;
  }
  if ([request[@"command"] isEqual:@"fabric_titlebar_hits"]) {
    fabric_web_window->fabricTitlebarControls_.clear();
    for (NSArray *span in request[@"args"][@"controls"])
      fabric_web_window->fabricTitlebarControls_.emplace_back([span[0] doubleValue], [span[1] doubleValue]);
    return;
  }
  if ([request[@"command"] isEqual:@"window_action"]) {
    NSString *action = request[@"args"][@"action"];
    BlenderWindow *window = fabric_web_window;
    if ([action isEqual:@"drag"]) {
      NSEvent *event = NSApp.currentEvent;
      if (event.type == NSEventTypeLeftMouseDown && !(window.styleMask & NSWindowStyleMaskFullScreen))
        [window performWindowDragWithEvent:event];
    }
    else if ([action isEqual:@"minimize"]) [window miniaturize:nil];
    else if ([action isEqual:@"fullscreen"]) [window fabricFullScreen:nil];
    else if ([action isEqual:@"maximize"]) [window zoom:nil];
    else if ([action isEqual:@"close"]) {
      window->fabricSimple_ = NO; fabric_web_frame();
      [window fabricClose:nil];
    }
    NSDictionary *reply = @{@"id": request[@"id"], @"result": [NSNull null]};
    NSData *encoded = [NSJSONSerialization dataWithJSONObject:reply options:0 error:nil];
    NSString *json = [[NSString alloc] initWithData:encoded encoding:NSUTF8StringEncoding];
    [message.webView evaluateJavaScript:[@"window.__fabricDeliver(" stringByAppendingFormat:@"%@)",json] completionHandler:nil];
    [json release];
    return;
  }
  fabric_web_requests.emplace_back([(NSString *)message.body UTF8String]);
}
- (void)webView:(WKWebView *)webView runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
 initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))completionHandler
{
  NSOpenPanel *panel = [NSOpenPanel openPanel];
  panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
  panel.canChooseDirectories = parameters.allowsDirectories;
  [panel beginSheetModalForWindow:fabric_web_window completionHandler:^(NSModalResponse response) {
    completionHandler(response == NSModalResponseOK ? panel.URLs : nil);
  }];
}
@end

extern "C" bool GHOST_FabricEmbeddedView(const char *url, bool simple)
{
  if (fabric_close_pending) return fabric_web_window != nil;
  simple = false;  // Blender is the sole 3D viewport; WebKit hosts Fabric controls.
  if (!fabric_web_window) {
    for (NSWindow *candidate in NSApp.windows) {
      if ([candidate isKindOfClass:[BlenderWindow class]] &&
          !((BlenderWindow *)candidate).windowCocoa->isDialog()) {
        fabric_web_window = (BlenderWindow *)candidate;
        break;
      }
    }
  }
  BlenderWindow *window = fabric_web_window;
  if (!window) return false;
  window->fabricSimple_ = simple;
  if (!window->fabricWebView_) {
    if (!url || !url[0]) return false;
    window->fabricWebPort_ = [NSURL URLWithString:@(url)].port.integerValue;
    FabricEmbeddedBridge *bridge = [[FabricEmbeddedBridge alloc] init];
    WKWebViewConfiguration *configuration = [[WKWebViewConfiguration alloc] init];
    [configuration.userContentController addScriptMessageHandler:bridge name:@"fabricInvoke"];
    FabricEmbeddedWebView *web = [[FabricEmbeddedWebView alloc] initWithFrame:window.contentView.bounds configuration:configuration];
    web.wantsLayer = YES;
    [web setValue:@NO forKey:@"drawsBackground"];
    if (@available(macOS 12.0, *)) web.underPageBackgroundColor = NSColor.clearColor;
    web.UIDelegate = bridge; web.navigationDelegate = bridge;
    window->fabricWebView_ = web; window->fabricWebBridge_ = bridge;
    for (NSView *view in window.contentView.subviews) if ([view isKindOfClass:[NSButton class]]) view.hidden = YES;
    window.contentView.postsFrameChangedNotifications = YES;
    [[NSNotificationCenter defaultCenter] addObserver:bridge selector:@selector(parentFrameChanged:)
        name:NSViewFrameDidChangeNotification object:window.contentView];
    [window.contentView addSubview:web];
    NSView *cover = fabric_startup_cover(window);
    if (cover) [window.contentView addSubview:cover positioned:NSWindowAbove relativeTo:web];
    [web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@(url)]]];
    [configuration release];
  }
  fabric_web_frame();
  window.systemCocoa->handleWindowEvent(GHOST_kEventWindowSize, window.windowCocoa);
  [NSApp unhide:nil];
  [window makeKeyAndOrderFront:nil];
  [window makeFirstResponder: simple ? window->fabricWebView_ : window.contentView];
  return true;
}
extern "C" const char *GHOST_FabricNextWebRequest()
{
  static std::string result;
  if (fabric_web_requests.empty()) return nullptr;
  result = std::move(fabric_web_requests.front()); fabric_web_requests.pop_front();
  return result.c_str();
}
extern "C" void GHOST_FabricWebDeliver(const char *payload)
{
  if (!fabric_web_window || !fabric_web_window->fabricWebView_ || !payload) return;
  NSString *json = [NSString stringWithUTF8String:payload];
  if (!json) return;
  NSString *script = [NSString stringWithFormat:@"window.__fabricDeliver(%@)",json];
  [fabric_web_window->fabricWebView_ evaluateJavaScript:script completionHandler:nil];
}

extern "C" const char *GHOST_FabricWindowState()
{
  static std::string result;
  if (!fabric_web_window) return nullptr;
  NSRect bounds = fabric_web_window.contentView.bounds;
  int visible = 0;
  for (NSWindow *window in NSApp.windows)
    if ([window isKindOfClass:[BlenderWindow class]] && window.visible) visible++;
  NSDictionary *value = @{@"window": @(fabric_web_window.windowNumber),
    @"width": @(bounds.size.width), @"height": @(bounds.size.height),
    @"pixel_scale": @(fabric_web_window.windowCocoa->getNativePixelSize()),
    @"simple": @(fabric_web_window->fabricSimple_), @"visible_windows": @(visible),
    @"hidden": @(NSApp.hidden), @"close_pending": @(fabric_close_pending),
    @"title": fabric_web_window.title,
    @"native_titlebar": @((fabric_web_window.styleMask & NSWindowStyleMaskTitled) != 0),
    @"minimized": @(fabric_web_window.miniaturized),
    @"fullscreen": @((fabric_web_window.styleMask & NSWindowStyleMaskFullScreen) != 0)};
  NSData *encoded = [NSJSONSerialization dataWithJSONObject:value options:0 error:nil];
  result.assign((const char *)encoded.bytes, encoded.length);
  return result.c_str();
}
extern "C" void GHOST_FabricWebLayout(const char *payload)
{
  if (!fabric_web_window || !payload) return;
  NSString *json = [NSString stringWithUTF8String:payload];
  if (!json) return;
  NSString *script = [NSString stringWithFormat:@"window.__fabricSetLayout && window.__fabricSetLayout(%@)",json];
  [fabric_web_window->fabricWebView_ evaluateJavaScript:script completionHandler:nil];
}

// Blender popups share its Metal surface, beneath WebKit. Cut their rectangles
// out of both WebKit drawing and hit testing, in logical top-left CSS points.
extern "C" void GHOST_FabricNativePopups(void *handle, const float *rects, int count, bool modal)
{
  auto *ghost = static_cast<GHOST_WindowCocoa *>(handle);
  BlenderWindow *window = ghost ? ghost->getViewWindow() : nil;
  if (!window || window != fabric_web_window || !window->fabricWebView_) return;
  FabricEmbeddedWebView *web = (FabricEmbeddedWebView *)window->fabricWebView_;
  std::vector<NSRect> next;
  NSMutableArray *values = [NSMutableArray array];
  {
    const CGFloat scale = window.windowCocoa->getNativePixelSize();
    for (int i = 0; i < count; i++) {
      const float *r = rects + i * 4;
      NSRect css = NSMakeRect(r[0] / scale, window.contentView.bounds.size.height - r[3] / scale,
                             (r[2] - r[0]) / scale, (r[3] - r[1]) / scale);
      next.push_back(css);
      [values addObject:@[@(css.origin.x), @(css.origin.y), @(css.size.width), @(css.size.height)]];
    }
  }
  bool changed = next.size() != window->fabricNativePopups_.size() || modal != bool(window->fabricNativeModal_);
  if (!changed) for (size_t i = 0; i < next.size(); i++)
    if (!NSEqualRects(next[i], window->fabricNativePopups_[i])) { changed = true; break; }
  if (!changed) return;
  const bool opening = !window->fabricNativeModal_ && modal;
  const bool closing = window->fabricNativeModal_ && !modal;
  if (opening) {
    NSResponder *responder = window.firstResponder;
    window->fabricPopupHadWebFocus_ = [responder isKindOfClass:[NSView class]] &&
        [(NSView *)responder isDescendantOf:web];
    if (window->fabricPopupHadWebFocus_) [window makeFirstResponder:window.contentView];
  }
  window->fabricNativePopups_ = std::move(next);
  window->fabricNativeModal_ = modal;
  if (closing && window->fabricPopupHadWebFocus_) {
    window->fabricPopupHadWebFocus_ = NO;
    [window makeFirstResponder:web];
  }
  NSData *encoded = [NSJSONSerialization dataWithJSONObject:values options:0 error:nil];
  NSString *json = [[[NSString alloc] initWithData:encoded encoding:NSUTF8StringEncoding] autorelease];
  NSString *script = [NSString stringWithFormat:@"window.__fabricSetNativePopups && window.__fabricSetNativePopups(%@)", json];
  [web evaluateJavaScript:script completionHandler:nil];
}


/* Publish the same region bounds that Blender just drew, including live resize. */
extern "C" void GHOST_FabricNativeChatLayout(void *handle, const float *rect, const float *activity)
{
  auto *ghost = static_cast<GHOST_WindowCocoa *>(handle);
  BlenderWindow *window = ghost ? ghost->getViewWindow() : nil;
  if (!window || window != fabric_web_window || !window->fabricWebView_) return;
  const CGFloat scale = ghost->getNativePixelSize();
  const NSSize size = window.contentView.bounds.size;
  auto bounds = [&](const float *r) -> id {
    if (!r) return [NSNull null];
    return @{@"x": @(r[0] / scale), @"y": @(size.height - r[3] / scale),
      @"w": @((r[2] - r[0]) / scale), @"h": @((r[3] - r[1]) / scale),
      @"right": @(size.width - r[2] / scale), @"bottom": @(r[1] / scale)};
  };
  NSData *encoded = [NSJSONSerialization dataWithJSONObject:@[bounds(rect), bounds(activity)] options:0 error:nil];
  std::string json((const char *)encoded.bytes, encoded.length);
  if (json == window->fabricChatLayout_) return;
  window->fabricChatLayout_ = json;
  NSString *script = [NSString stringWithFormat:@"window.__fabricSetNativeChat && window.__fabricSetNativeChat(...%@)", @(json.c_str())];
  [window->fabricWebView_ evaluateJavaScript:script completionHandler:nil];
}

/* SPDX-License-Identifier: GPL-2.0-or-later */
#include "GHOST_FabricUpdaterCocoa.hh"

#ifdef WITH_FABRIC_UPDATER
#  import <Sparkle/Sparkle.h>

/* App-lifetime ownership: Sparkle's delegates are weak. The updater never
 * terminates Fabric on a timer; automatic installs wait for normal shutdown,
 * which already saves dirty conversations before the process exits. */
@interface FabricUpdateController : NSObject <NSMenuItemValidation> {
  SPUStandardUpdaterController *controller_;
}
- (void)start;
- (void)checkForUpdates:(id)sender;
- (void)toggleAutomaticUpdates:(id)sender;
@end

@implementation FabricUpdateController
- (void)start
{
  if (controller_) return;
  controller_ = [[SPUStandardUpdaterController alloc] initWithStartingUpdater:YES
      updaterDelegate:nil userDriverDelegate:nil];
}
- (void)checkForUpdates:(id)sender
{
  [self start];
  [controller_ checkForUpdates:sender];
}
- (void)toggleAutomaticUpdates:(id)sender
{
  [self start];
  SPUUpdater *updater = controller_.updater;
  const BOOL enabled = !(updater.automaticallyChecksForUpdates &&
                          updater.automaticallyDownloadsUpdates);
  updater.automaticallyChecksForUpdates = enabled;
  updater.automaticallyDownloadsUpdates = enabled;
}
- (BOOL)validateMenuItem:(NSMenuItem *)item
{
  if (item.action == @selector(toggleAutomaticUpdates:)) {
    item.state = controller_ && controller_.updater.automaticallyChecksForUpdates &&
        controller_.updater.automaticallyDownloadsUpdates ? NSControlStateValueOn :
                                                           NSControlStateValueOff;
    return controller_ != nil;
  }
  return controller_ && controller_.updater.canCheckForUpdates;
}
@end

static FabricUpdateController *fabric_updates = nil;
static FabricUpdateController *fabric_update_controller()
{
  if (!fabric_updates) fabric_updates = [[FabricUpdateController alloc] init];
  return fabric_updates;
}

void fabric_updater_start()
{
  /* Skip Python/background runs, which do not call applicationDidFinishLaunching.
   * Keep update checks and framework initialization off the startup/splash path. */
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC),
                 dispatch_get_main_queue(), ^{ [fabric_update_controller() start]; });
}

void fabric_updater_add_menu(NSMenu *menu)
{
  FabricUpdateController *target = fabric_update_controller();
  NSMenuItem *check = [menu addItemWithTitle:@"Check for Updates…"
                                    action:@selector(checkForUpdates:) keyEquivalent:@""];
  check.target = target;
  NSMenuItem *automatic = [menu addItemWithTitle:@"Automatically Update Fabric3D"
      action:@selector(toggleAutomaticUpdates:) keyEquivalent:@""];
  automatic.target = target;
  [menu addItem:[NSMenuItem separatorItem]];
}
#else
void fabric_updater_start() {}
void fabric_updater_add_menu(NSMenu * /*menu*/) {}
#endif

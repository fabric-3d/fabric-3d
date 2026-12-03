/* SPDX-License-Identifier: GPL-2.0-or-later */

#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>
#include <cstdio>
#include <cstring>
#include <unistd.h>

/* A second app copy can be launched by Finder even with the same bundle ID.
 * Forward to the existing process before Blender creates a window or starts
 * its renderer worker. Background/script invocations remain independent. */
@interface FabricDocumentForwarder : NSObject <NSApplicationDelegate> {
 @public
  NSRunningApplication *target;
  bool received_documents;
  bool failed;
}
- (BOOL)forwardFiles:(NSArray<NSString *> *)filenames;
@end

@implementation FabricDocumentForwarder
- (BOOL)forwardFiles:(NSArray<NSString *> *)filenames
{
  received_documents = true;
  NSAppleEventDescriptor *documents = [NSAppleEventDescriptor listDescriptor];
  NSInteger index = 1;
  for (NSString *filename in filenames) {
    NSURL *url = [NSURL fileURLWithPath:filename];
    [documents insertDescriptor:[NSAppleEventDescriptor descriptorWithFileURL:url]
                        atIndex:index++];
  }
  NSAppleEventDescriptor *event = [NSAppleEventDescriptor
      appleEventWithEventClass:kCoreEventClass
                      eventID:kAEOpenDocuments
             targetDescriptor:[NSAppleEventDescriptor descriptorWithProcessIdentifier:target.processIdentifier]
                     returnID:kAutoGenerateReturnID
                transactionID:kAnyTransactionID];
  [event setParamDescriptor:documents forKeyword:keyDirectObject];
  NSError *error = nil;
  [event sendEventWithOptions:NSAppleEventSendNoReply timeout:10 error:&error];
  if (error) {
    failed = true;
    fprintf(stderr, "Fabric3D: could not forward document to the open session: %s\n",
            error.localizedDescription.UTF8String);
  }
  [target activateWithOptions:NSApplicationActivateIgnoringOtherApps];
  return error == nil;
}

- (BOOL)application:(NSApplication *)application openFile:(NSString *)filename
{
  return [self forwardFiles:@[filename]];
}

- (void)application:(NSApplication *)application openFiles:(NSArray<NSString *> *)filenames
{
  const BOOL success = [self forwardFiles:filenames];
  [application replyToOpenOrPrint:success ? NSApplicationDelegateReplySuccess :
                                          NSApplicationDelegateReplyFailure];
}
@end

/* -1: continue normal startup, 0: handed off, 1: handoff failed. */
extern "C" int GHOST_FabricForwardToRunningInstance(int argc, const char **argv)
{
  @autoreleasepool {
    NSString *identifier = NSBundle.mainBundle.bundleIdentifier;
    if (![identifier hasPrefix:@"com.fabric3d.blender-view"]) {
      return -1;
    }
    NSMutableArray<NSString *> *files = [NSMutableArray array];
    for (int i = 1; i < argc; i++) {
      if (strncmp(argv[i], "-psn_", 5) == 0) {
        continue;
      }
      /* Never redirect headless renders, automation, or CLI options. */
      NSString *argument = [NSString stringWithUTF8String:argv[i]];
      if (argv[i][0] == '-' || ![argument.pathExtension.lowercaseString isEqualToString:@"blend"]) {
        return -1;
      }
      [files addObject:argument.stringByStandardizingPath];
    }
    NSRunningApplication *current = NSRunningApplication.currentApplication;
    NSRunningApplication *primary = nil;
    for (NSRunningApplication *candidate in
         [NSRunningApplication runningApplicationsWithBundleIdentifier:identifier]) {
      if (candidate.processIdentifier == getpid() || candidate.terminated ||
          candidate.activationPolicy == NSApplicationActivationPolicyProhibited) {
        continue;
      }
      NSComparisonResult order = [candidate.launchDate compare:current.launchDate];
      if (order == NSOrderedDescending ||
          (order == NSOrderedSame && candidate.processIdentifier > getpid())) {
        continue;
      }
      if (!primary || [candidate.launchDate compare:primary.launchDate] == NSOrderedAscending) {
        primary = candidate;
      }
    }
    if (!primary) {
      return -1;
    }
    if (files.count) {
      FabricDocumentForwarder *forwarder = [[FabricDocumentForwarder alloc] init];
      forwarder->target = primary;
      const bool success = [forwarder forwardFiles:files];
      [forwarder release];
      return success ? 0 : 1;
    }
    /* Finder supplies documents as an open-documents event, not necessarily
     * argv. Receive that event without creating a Blender window. */
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    FabricDocumentForwarder *forwarder = [[FabricDocumentForwarder alloc] init];
    forwarder->target = primary;
    [NSApp setDelegate:forwarder];
    [NSApp finishLaunching];
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:1.0];
    while (!forwarder->received_documents && deadline.timeIntervalSinceNow > 0) {
      NSEvent *event = [NSApp nextEventMatchingMask:NSEventMaskAny
                                         untilDate:deadline
                                            inMode:NSDefaultRunLoopMode
                                           dequeue:YES];
      if (event) {
        [NSApp sendEvent:event];
      }
    }
    [primary activateWithOptions:NSApplicationActivateIgnoringOtherApps];
    const bool failed = forwarder->failed;
    [NSApp setDelegate:nil];
    [forwarder release];
    return failed ? 1 : 0;
  }
}

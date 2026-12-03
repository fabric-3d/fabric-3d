(() => {
  window.FabricAnimation = class {
    constructor(panel, {seek, save, cameras, counter, toolbar}) {
      this.panel = panel;
      this.seek = seek;
      this.save = save;
      this.cameras = cameras;
      const find = selector => panel.querySelector(selector);
      this.picker = toolbar.querySelector('[data-animation-clip]');
      this.play = toolbar.querySelector('[data-animation-play]');
      this.scrubber = find('[data-animation-frame]');
      this.counter = counter;
      this.playIcon = this.play.querySelector('[data-play-icon]');
      this.pauseIcon = this.play.querySelector('[data-pause-icon]');
      this.keys = find('[data-animation-keys]');
      this.keyForm = find('[data-animation-key]');
      this.lengthForm = find('[data-animation-length]');
      this.camera = find('[data-animation-camera]');
      this.cameraControl = find('[data-animation-cameras]');
      this.status = find('[data-animation-status]');
      this.picker.onchange = () => this.select(this.picker.value);
      this.camera.onchange = () => this.cameras(this.camera.value);
      this.play.onclick = () => this.playing ? this.stop() : this.start();
      this.scrubber.oninput = () => {
        this.stop();
        this.setFrame(this.scrubber.valueAsNumber);
      };
      this.keyForm.onsubmit = event => {
        event.preventDefault();
        this.changeKey();
      };
      this.lengthForm.onsubmit = event => {
        event.preventDefault();
        this.retime(this.lengthForm.elements.end.valueAsNumber);
      };
    }

    open(asset, clips, cameraNames, locked, preferredClip) {
      if (this.asset === asset && this.clips === clips && this.locked === locked) return;
      const changed = this.asset !== asset || this.clips !== clips;
      const previousClips = new Set((this.clips ?? []).map(clip => clip.name));
      this.asset = asset;
      this.clips = clips;
      this.locked = locked;
      const metadata = new Map((asset.animation ?? []).map(clip => [clip.name, clip]));
      const authored = new Map((asset.animation ?? []).filter(clip => !clip.imported && clip.tracks?.length).map(clip => [clip.name, clip]));
      this.items = clips.map(clip => {
        const editable = authored.get(clip.name);
        if (!editable) {
          const declared = metadata.get(clip.name)?.fps;
          const fps = Number.isFinite(declared) && declared > 0 ? declared : 24;
          return {name:clip.name, fps, start:1, end:1+Math.round(clip.duration*fps), source_only:metadata.get(clip.name)?.source_only === true};
        }
        const frames = editable.tracks.flatMap(track => track.keys.map(key => key.frame));
        return {...editable, start:Math.min(...frames), end:Math.max(...frames)};
      });
      if (changed) {
        this.stop();
        const active = (asset.animation ?? []).filter(clip => clip.imported && !clip.source_only &&
          clip.bindings?.some(binding => binding.muted === false));
        const introduced = active.find(clip => !previousClips.has(clip.name));
        const selectedName = introduced?.name ?? preferredClip ?? active[0]?.name;
        const preferred = this.items.findIndex(clip => clip.name === selectedName && !clip.source_only);
        const fallback = this.items.findLastIndex(clip => !clip.source_only);
        this.picker.replaceChildren(...this.items.map((clip,index) =>
          new Option((clip.name || 'Clip '+(index+1)) + (clip.source_only ? ' · source rig' : ''),String(index))));
        this.camera.replaceChildren(new Option('View · Orbit',''), ...cameraNames.map((name,index) =>
          new Option('View · '+(name || 'Camera '+(index+1)),String(index))));
        this.cameraControl.hidden = !cameraNames.length;
        const activeCamera = asset.cameras?.find(camera => camera.active && camera.resolution);
        const activeIndex = activeCamera ? cameraNames.indexOf(activeCamera.name) : -1;
        this.camera.value = activeIndex < 0 ? '' : String(activeIndex);
        this.cameras(this.camera.value);
        this.select(String(preferred >= 0 ? preferred : Math.max(0,fallback)));
      } else {
        this.updateEditability();
      }
    }

    clear(message) {
      this.stop();
      this.asset = null;
      this.clips = null;
      this.items = [];
      this.picker.replaceChildren();
      this.cameraControl.hidden = true;
      this.select('');
      this.status.textContent = message;
    }

    select(index) {
      this.stop();
      this.picker.value = index;
      this.clip = this.items[index];
      this.picker.disabled = !this.items.length;
      this.play.disabled = this.scrubber.disabled = !this.clip;
      this.keys.replaceChildren();
      this.keyForm.hidden = true;
      this.lengthForm.hidden = !this.clip?.tracks;
      this.status.textContent = !this.clip ? 'No animation clips' :
        this.clip.tracks ? '' : 'Imported clip · Playback only';
      if (!this.clip) {
        this.counter.textContent = '';
        return;
      }
      const {start,end,tracks} = this.clip;
      this.scrubber.min = start;
      this.scrubber.max = end;
      this.lengthForm.elements.end.min = start+1;
      this.lengthForm.elements.end.value = end;
      this.setFrame(start);
      if (!tracks) return;

      const keyButtons = [];
      for (const [trackIndex,track] of tracks.entries()) {
        const row = document.createElement('div');
        row.className = 'key-row';
        const name = document.createElement('span');
        name.className = 'key-target';
        const target = track.bone
          ? track.bone+' · '+(track.channel==='rotation'?'Rotation':'Location')
          : track.name;
        name.textContent = target;
        name.title = track.name+' · '+track.action_name;
        const rail = document.createElement('div');
        rail.className = 'key-rail';
        for (const [keyIndex,key] of track.keys.entries()) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'key-marker';
          button.setAttribute('aria-label',target+' · Frame '+key.frame);
          button.setAttribute('aria-pressed','false');
          button.title = 'Frame '+key.frame;
          button.style.left = 100*(key.frame-start)/Math.max(1,end-start)+'%';
          button.onclick = () => {
            this.stop();
            for (const marker of keyButtons) marker.setAttribute('aria-pressed',String(marker===button));
            this.setFrame(key.frame);
            this.chooseKey(trackIndex,keyIndex);
          };
          rail.append(button);
          keyButtons.push(button);
        }
        row.append(name,rail);
        this.keys.append(row);
      }
      this.updateEditability();
    }

    setFrame(frame) {
      if (!this.clip) return;
      const {start,end,fps} = this.clip;
      this.frame = Math.min(end,Math.max(start,frame));
      this.scrubber.value = Math.round(this.frame);
      this.counter.textContent = `Frame ${Math.round(this.frame)} / ${end} · ${fps} fps`;
      this.seek(this.clip.name, (this.frame-start)/fps);
    }

    start() {
      if (!this.clip) return;
      const {start,end,fps} = this.clip;
      const from = this.frame >= end ? start : this.frame;
      const began = performance.now();
      this.playing = true;
      this.updatePlayIcon();
      const tick = now => {
        this.setFrame(from+(now-began)*fps/1000);
        if (this.frame < end) this.tick = requestAnimationFrame(tick);
        else this.stop();
      };
      this.tick = requestAnimationFrame(tick);
    }

    stop() {
      cancelAnimationFrame(this.tick);
      this.playing = false;
      this.updatePlayIcon();
    }

    updatePlayIcon() {
      this.playIcon.hidden = this.playing;
      this.pauseIcon.hidden = !this.playing;
      const label = this.playing ? 'Pause' : 'Play';
      this.play.title = label;
      this.play.setAttribute('aria-label', label);
    }

    chooseKey(trackIndex, keyIndex) {
      this.keyIndex = [trackIndex,keyIndex];
      const track = this.clip.tracks[trackIndex];
      const key = track.keys[keyIndex];
      const fields = this.keyForm.elements;
      this.keyForm.hidden = false;
      fields.frame.value = key.frame;
      this.keyForm.querySelector('[data-key-space]').textContent = track.bone
        ? track.bone+' · '+(track.channel==='rotation'?'Rotation (°)':'Local location')
        : 'World location';
      const values = track.bone ? key.value : key.position;
      for (const [i,axis] of ['x','y','z'].entries()) fields[axis].value = values[i];
      this.updateEditability();
    }

    updateEditability() {
      for (const control of [...this.keyForm.elements,...this.lengthForm.elements]) {
        control.disabled = this.locked;
      }
    }

    changeKey() {
      if (this.locked || !this.clip?.tracks) return;
      const [trackIndex,keyIndex] = this.keyIndex;
      const track = this.clip.tracks[trackIndex];
      const fields = this.keyForm.elements;
      const frame = fields.frame.valueAsNumber;
      if (track.keys.some((key,index) => index!==keyIndex && key.frame===frame)) {
        this.status.textContent = 'This track already has a key on that frame.';
        return;
      }
      const field = track.bone ? 'value' : 'position';
      const values = ['x','y','z'].map(axis => fields[axis].valueAsNumber);
      const keys = track.keys.map((key,index) => index===keyIndex ? {frame,[field]:values} : key);
      keys.sort((a,b) => a.frame-b.frame);
      this.commit([{...track,keys}]);
    }

    retime(end) {
      if (this.locked || !this.clip?.tracks || end===this.clip.end) return;
      const {start, tracks} = this.clip;
      const frames = [...new Set(tracks.flatMap(track => track.keys.map(key => key.frame)))].sort((a,b)=>a-b);
      if (end-start < frames.length-1) {
        this.status.textContent = 'Choose a longer range to keep the keyframes on separate frames.';
        return;
      }
      const mapping = new Map();
      let previous = start-1;
      for (const [index,frame] of frames.entries()) {
        const ideal = start+Math.round((frame-start)*(end-start)/(this.clip.end-start));
        previous = Math.min(end-(frames.length-index-1), Math.max(previous+1,ideal));
        mapping.set(frame,previous);
      }
      this.commit(tracks.map(track => ({
        ...track,keys:track.keys.map(key => ({...key,frame:mapping.get(key.frame)}))
      })));
    }

    commit(tracks) {
      this.stop();
      this.status.textContent = 'Updating keyframes…';
      this.save(tracks.map(track => ({...track,action:track.bone?'animate_bone':'animate'})));
    }
  };
})();

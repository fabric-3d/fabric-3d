(() => {
  function draw(card) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 500;
    canvas.setAttribute('role','img');
    canvas.setAttribute('aria-label',card.title);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f7f5ed';
    ctx.fillRect(0,0,500,500);
    ctx.lineJoin = ctx.lineCap = 'round';
    for (const stroke of card.strokes ?? []) {
      ctx.beginPath();
      stroke.points.forEach(([x,y], index) => {
        if (index) ctx.lineTo(x*4.6+20,y*4.6+20);
        else ctx.moveTo(x*4.6+20,y*4.6+20);
      });
      ctx.lineWidth = stroke.width*4.6;
      if (stroke.closed) {
        ctx.closePath();
        ctx.fillStyle = stroke.color;
        ctx.fill();
      } else {
        ctx.strokeStyle = stroke.color;
        ctx.stroke();
      }
    }
    return canvas;
  }

  async function reference(card) {
    if (card.file) return card.file;
    if (!card.strokes?.length) return null;
    const blob = await new Promise(resolve => draw(card).toBlob(resolve,'image/png'));
    if (!blob) return null;
    const name = card.title.replace(/[^\w -]/g,'').trim().slice(0,50) || 'Concept sketch';
    return new File([blob],name+'.png',{type:'image/png'});
  }

  class Storyboard {
    constructor(panel, current, onChange, addFiles, ask, onReferencesChange, contextMenu) {
      this.panel = panel;
      this.current = current;
      this.onChange = onChange;
      this.onReferencesChange = onReferencesChange;
      this.contextMenu = contextMenu;
      this.urls = [];
      this.grid = panel.querySelector('[data-board-grid]');
      this.detail = panel.querySelector('[data-board-detail]');
      this.title = this.detail.elements.title;
      this.detail.onsubmit = event => event.preventDefault();
      this.detail.oninput = () => {
        const card = this.selected;
        if (!card) return;
        card.title = this.title.value;
        const item = this.grid.querySelector('[aria-pressed=true]');
        const label = item?.querySelector('.board-card-title');
        if (label) label.title = label.textContent = card.title || 'Untitled note';
        item?.parentElement.querySelector('input').setAttribute('aria-label','Use in chat: '+(card.title||'Untitled note'));
        this.onReferencesChange();
      };
      const picker = panel.querySelector('[data-board-file]');
      panel.querySelector('[data-board-import]').onclick = () => picker.click();
      picker.onchange = () => {
        addFiles(Array.from(picker.files),current());
        picker.value = '';
      };
      panel.querySelector('[data-board-delete]').onclick = () => {
        this.remove(current(),this.selected);
      };
      for (const button of panel.querySelectorAll('[data-board-agent]')) {
        button.onclick = () => ask(button.dataset.boardAgent);
      }
    }

    get selected() {
      const target = this.current();
      return target.board[target.boardSelection];
    }

    remove(target,card) {
      if(target.busy||this.current()!==target)return;
      const index=target.board.indexOf(card);
      if(index<0)return;
      target.boardReferences.delete(card);
      target.board.splice(index,1);
      if(index<target.boardSelection)target.boardSelection--;
      else if(index===target.boardSelection)target.boardSelection=Math.min(index,target.board.length-1);
      this.onChange();
      this.onReferencesChange();
      (this.grid.querySelector('[aria-pressed=true]')||this.panel.querySelector('[data-board-import]'))
        .focus({preventScroll:true});
    }

    append(target,cards) {
      if (!cards.length) return;
      const start = target.board.length;
      target.board.push(...cards);
      target.boardSelection = start;
      if (this.current() === target) this.onChange();
    }

    render() {
      const target = this.current();
      const previous = this.urls;
      this.urls = [];
      const cards = target.board.map((card,index) => {
        const tile = document.createElement('div');
        tile.className = 'board-tile';
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'board-card';
        item.setAttribute('aria-pressed',String(index === target.boardSelection));
        item.setAttribute('aria-keyshortcuts','Shift+F10');
        if (card.file) {
          const image = document.createElement('img');
          image.alt = '';
          image.src = URL.createObjectURL(card.file);
          this.urls.push(image.src);
          item.append(image);
        } else if (card.strokes?.length) {
          item.append(draw(card));
        } else {
          const excerpt = document.createElement('span');
          excerpt.className = 'board-excerpt';
          excerpt.textContent = card.note;
          item.append(excerpt);
        }
        const title = document.createElement('span');
        title.className = 'board-card-title';
        title.title = title.textContent = card.title || 'Untitled note';
        item.append(title);
        if (card.agent) {
          const author = document.createElement('small');
          author.dataset.agentColor = card.agent;
          author.textContent = '@'+card.agent;
          item.append(author);
        }
        item.onclick = () => {
          target.boardSelection = index;
          if (!target.busy && card.note && !card.file && !card.strokes?.length) {
            target.boardReferences.add(card);
            this.onReferencesChange();
          }
          this.onChange();
          this.grid.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
        };
        const openMenu = event => this.contextMenu(event,[
          {label:'Delete reference',disabled:target.busy,run:()=>this.remove(target,card)}
        ]);
        item.oncontextmenu = openMenu;
        item.onkeydown = event => {
          if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10'))openMenu(event);
        };
        const label = document.createElement('label');
        label.className = 'board-use';
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = target.boardReferences.has(card);
        check.disabled = target.busy;
        check.setAttribute('aria-label','Use in chat: '+(card.title||'Untitled note'));
        check.onchange = () => {
          if (check.checked) target.boardReferences.add(card);
          else target.boardReferences.delete(card);
          this.onReferencesChange();
        };
        label.append(check,'Use in chat');
        tile.append(item,label);
        return tile;
      });
      this.grid.replaceChildren(...cards);
      for (const url of previous) URL.revokeObjectURL(url);
      this.panel.querySelector('[data-board-empty]').hidden = !!cards.length;
      this.panel.querySelector('[data-board-reference-hint]').hidden = !cards.length;
      this.detail.hidden = !this.selected;
      this.title.disabled = target.busy;
      this.panel.querySelector('[data-board-delete]').disabled = target.busy;
      if (this.selected) {
        this.title.value = this.selected.title;
      }
    }
  }

  window.FabricStoryboard = {Storyboard,reference};
})();

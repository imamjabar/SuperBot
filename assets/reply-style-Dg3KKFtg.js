var e=[`default`,`conversational`];function t(e){return e===`conversational`}var n=/^ {0,3}(`{3,}|~{3,})/,r=/^ {0,3}([-*+]\s|\d{1,3}[.)]\s|\|)/;function i(e){let t=[],i=[],a=null,o=()=>{let e=i.join(`
`).trimEnd();if(i=[],!e.trim())return;let n=t.at(-1);n!==void 0&&r.test(e)&&r.test(n.split(`
`).at(-1)??``)?t[t.length-1]=`${n}\n\n${e}`:t.push(e)};for(let t of e.split(`
`)){let e=n.exec(t);a?(i.push(t),e&&e[1][0]===a[0]&&e[1].length>=a.length&&t.trim()===e[1]&&(a=null)):e?(a=e[1],i.push(t)):t.trim()?i.push(t):o()}return o(),t}export{t as n,i as r,e as t};
'use strict';
const link=document.querySelector('#link');
function destination(text){
 if(!/^https:\/\/[a-z0-9-]+(?:\.free\.pinggy\.net|\.run\.pinggy-free\.link|\.a\.free\.pinggy\.link)\/#[a-f0-9]{48}$/.test(text.trim()))return null;
 return text.trim()
}
document.querySelector('form').addEventListener('submit',event=>{
 event.preventDefault();
 const invitation=destination(link.value);
 if(!invitation){
 document.querySelector('small').textContent='请复制主人的完整邀请链接，包含 # 后面的字符。';link.focus();return
 }
 link.value='';location.assign(invitation)
});

//! Тонкий координатор системного помощника и Xray.
use std::{path::Path,time::Duration};
use serde_json::Value;
use crate::{helper::{Helper,HelperInfo},xray::XrayProcess};

pub struct Engine { helper: Option<Helper>, xray: Option<XrayProcess>, proxy_enabled: bool }
impl Engine {
 pub fn new()->Self{Self{helper:None,xray:None,proxy_enabled:false}}
 pub fn start_helper(&mut self,exe:impl AsRef<Path>)->Result<HelperInfo,String>{
  let(helper,info)=Helper::start(exe).map_err(|e|format!("Не удалось запустить системный помощник: {e}"))?;
  self.helper=Some(helper);Ok(info)
 }
 pub fn connect(&mut self,xray_exe:impl AsRef<Path>,config:&Value,port:u16,timeout:Duration,system_proxy:bool,bypass:&str)->Result<(),String>{
  self.disconnect()?;
  let mut process=XrayProcess::start(xray_exe,config,port,timeout,self.helper.as_mut())?;
  if system_proxy {
   let proxy=format!("127.0.0.1:{port}");
   if let Some(helper)=self.helper.as_mut(){
    if let Err(e)=helper.set_proxy(&proxy,bypass){let _=process.stop(self.helper.as_mut());return Err(format!("Не удалось включить системный прокси: {e}"));}
    self.proxy_enabled=true;
   } else {let _=process.stop(None);return Err("Системный помощник не запущен".into());}
  }
  self.xray=Some(process);Ok(())
 }
 pub fn disconnect(&mut self)->Result<(),String>{
  if self.proxy_enabled {if let Some(h)=self.helper.as_mut(){h.clear_proxy().map_err(|e|format!("Не удалось вернуть настройки прокси: {e}"))?;}self.proxy_enabled=false;}
  if let Some(mut process)=self.xray.take(){process.stop(self.helper.as_mut())?;}
  Ok(())
 }
 pub fn is_running(&self)->bool{self.xray.is_some()}
}
impl Default for Engine{fn default()->Self{Self::new()}}

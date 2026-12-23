//! Управление Xray: конфигурация передаётся через stdin и не пишется на диск.
use serde_json::Value;
use std::{io::Write,path::Path,process::{Child,Command,Stdio},sync::mpsc,thread,time::{Duration,Instant},net::{TcpStream,SocketAddr}};
use crate::helper::Helper;
pub struct XrayProcess{child:Child,output:String}
impl XrayProcess{
 pub fn start(exe:impl AsRef<Path>,config:&Value,port:u16,timeout:Duration,mut helper:Option<&mut Helper>)->Result<Self,String>{
  let exe=exe.as_ref();let dir=exe.parent().unwrap_or(Path::new("."));
  let mut child=Command::new(exe).args(["run","-format","json","-c","stdin:"]).current_dir(dir).env("XRAY_LOCATION_ASSET",dir).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e|format!("Не удалось запустить Xray: {e}"))?;
  if let Some(h)=helper.as_deref_mut(){let _=h.track(child.id());}
  let mut stdin=child.stdin.take().ok_or("Xray stdin unavailable")?;
  let data=serde_json::to_vec(config).map_err(|e|e.to_string())?;
  stdin.write_all(&data).map_err(|e|format!("Не удалось передать конфигурацию Xray: {e}"))?;drop(stdin);
  let(tx,rx)=mpsc::channel::<String>();
  for stream in [child.stdout.take(),child.stderr.take()].into_iter().flatten(){let tx=tx.clone();thread::spawn(move||{use std::io::{BufRead,BufReader};for line in BufReader::new(stream).lines().flatten(){let _=tx.send(line);}});}
  drop(tx);let until=Instant::now()+timeout;let mut output=String::new();
  loop{
   while let Ok(line)=rx.try_recv(){if output.len()<16_000{output.push_str(&line);output.push('\n');}}
   let addr:SocketAddr=format!("127.0.0.1:{port}").parse().map_err(|e|format!("invalid port address: {e}"))?;
   if output.contains(" started")&&TcpStream::connect_timeout(&addr,Duration::from_millis(300)).is_ok(){return Ok(Self{child,output});}
   if let Some(status)=child.try_wait().map_err(|e|e.to_string())?{return Err(format!("Xray завершился до запуска ({status}): {}",output.trim()));}
   if Instant::now()>=until{let _=child.kill();let _=child.wait();return Err(format!("Xray не успел запуститься: {}",output.trim()));}
   thread::sleep(Duration::from_millis(60));
  }
 }
 pub fn id(&self)->u32{self.child.id()}
 pub fn output(&self)->&str{&self.output}
 pub fn stop(&mut self,mut helper:Option<&mut Helper>)->Result<(),String>{
  if let Some(h)=helper.as_deref_mut(){let _=h.interrupt(self.child.id());}
  let until=Instant::now()+Duration::from_secs(4);
  loop{if self.child.try_wait().map_err(|e|e.to_string())?.is_some(){return Ok(());}if Instant::now()>=until{break;}thread::sleep(Duration::from_millis(50));}
  self.child.kill().map_err(|e|format!("Не удалось завершить Xray: {e}"))?;self.child.wait().map_err(|e|e.to_string())?;Ok(())
 }
}

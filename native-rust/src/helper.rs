//! IPC с существующим volna-helper.exe. Протокол совместим с helper.js.
use std::{io::{self,BufRead,BufReader,Write},path::Path,process::{Child,ChildStdin,Command,Stdio}};
pub struct Helper{child:Child,input:ChildStdin,output:BufReader<std::process::ChildStdout>}
#[derive(Debug,Clone,Default)]pub struct HelperInfo{pub admin:bool,pub os:String,pub machine:String}
impl Helper{
 pub fn start(exe:impl AsRef<Path>)->io::Result<(Self,HelperInfo)>{
  let mut child=Command::new(exe.as_ref()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).current_dir(exe.as_ref().parent().unwrap_or(Path::new("."))).spawn()?;
  let input=child.stdin.take().ok_or_else(||io::Error::other("helper stdin unavailable"))?;
  let stdout=child.stdout.take().ok_or_else(||io::Error::other("helper stdout unavailable"))?;
  let mut output=BufReader::new(stdout);let mut line=String::new();output.read_line(&mut line)?;
  let fields:Vec<&str>=line.trim_end().split('\t').collect();
  if fields.first()!=Some(&"ready"){let _=child.kill();return Err(io::Error::new(io::ErrorKind::InvalidData,"helper did not send ready"));}
  let info=HelperInfo{admin:fields.get(1)==Some(&"1"),os:fields.get(2).unwrap_or(&"").to_string(),machine:fields.get(3).unwrap_or(&"").to_string()};
  Ok((Self{child,input,output},info))
 }
 pub fn command(&mut self,fields:&[&str])->io::Result<Vec<String>>{
  if fields.iter().any(|s|s.chars().any(|c|c=='\t'||c=='\r'||c=='\n')){return Err(io::Error::new(io::ErrorKind::InvalidInput,"invalid helper field"));}
  writeln!(self.input,"{}",fields.join("\t"))?;self.input.flush()?;
  let mut line=String::new();if self.output.read_line(&mut line)?==0{return Err(io::Error::new(io::ErrorKind::BrokenPipe,"helper exited"));}
  let mut parts=line.trim_end().split('\t');
  match parts.next(){Some("ok")=>Ok(parts.map(str::to_owned).collect()),Some("err")=>Err(io::Error::new(io::ErrorKind::Other,format!("Windows error {}",parts.next().unwrap_or("?")))),_=>Err(io::Error::new(io::ErrorKind::InvalidData,"invalid helper response"))}
 }
 pub fn track(&mut self,pid:u32)->io::Result<()>{let p=pid.to_string();self.command(&["track",&p]).map(|_|())}
 pub fn interrupt(&mut self,pid:u32)->bool{let p=pid.to_string();self.command(&["interrupt",&p]).ok().and_then(|v|v.first().cloned()).as_deref()==Some("1")}
 pub fn set_proxy(&mut self,server:&str,bypass:&str)->io::Result<Vec<String>>{self.command(&["proxy",server,bypass])}
 pub fn clear_proxy(&mut self)->io::Result<()>{self.command(&["unproxy"]).map(|_|())}
 pub fn stop(mut self){let _=self.command(&["quit"]);let _=self.child.wait();}
}

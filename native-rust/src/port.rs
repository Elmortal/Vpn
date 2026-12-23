//! Подбор TCP/UDP порта для mixed-in Xray.
use std::net::{TcpListener,UdpSocket,SocketAddr,IpAddr,Ipv4Addr};
pub fn free_port(preferred:Option<u16>,allow_lan:bool)->std::io::Result<u16>{
 let ip=if allow_lan{IpAddr::V4(Ipv4Addr::UNSPECIFIED)}else{IpAddr::V4(Ipv4Addr::LOCALHOST)};
 if let Some(port)=preferred{if port>=1024&&available(ip,port){return Ok(port);}}
 for _ in 0..32{
  let tcp=TcpListener::bind(SocketAddr::new(ip,0))?;let port=tcp.local_addr()?.port();
  if let Ok(udp)=UdpSocket::bind(SocketAddr::new(ip,port)){drop(udp);drop(tcp);return Ok(port);}
 }
 Err(std::io::Error::new(std::io::ErrorKind::AddrNotAvailable,"no free TCP/UDP port found"))
}
fn available(ip:IpAddr,port:u16)->bool{
 let addr=SocketAddr::new(ip,port);
 match TcpListener::bind(addr){Ok(tcp)=>match UdpSocket::bind(addr){Ok(udp)=>{drop(udp);drop(tcp);true},Err(_)=>false},Err(_)=>false}
}
#[cfg(test)]mod tests{use super::*;#[test]fn chooses_ephemeral_port(){let p=free_port(None,false).unwrap();assert!(p>=1024);assert!(TcpListener::bind(("127.0.0.1",p)).is_ok());assert!(UdpSocket::bind(("127.0.0.1",p)).is_ok());}}

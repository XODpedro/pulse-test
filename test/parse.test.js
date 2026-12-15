const cp=require('child_process');
const IF=`
Existe 1 interface no sistema:

    Nome                   : Wi-Fi
    Descrição            : Intel(R) Wi-Fi 6 AX201 160MHz
    GUID                   : 1234
    Endereço físico       : aa:bb:cc:dd:ee:ff
    Tipo de interface      : Principal
    Estado                 : ligado
    SSID                   : MEO-ABC123
    AP BSSID               : 11:22:33:44:55:66
    Banda                  : 2,4 GHz
    Canal                  : 6
    Tipo de rede           : Infraestrutura
    Tipo de rádio          : 802.11n
    Autenticação           : WPA2-Pessoal
    Cifra                  : CCMP
    Modo de ligação        : Ligar automaticamente
    Velocidade de receção (Mbps)  : 72.2
    Velocidade de transmissão (Mbps) : 72.2
    Sinal                  : 48%
    Perfil                 : MEO-ABC123
`;
const NW=`
Nome da interface : Wi-Fi
Existem 3 redes atualmente visíveis.

SSID 1 : MEO-ABC123
    Tipo de rede            : Infraestrutura
    Autenticação          : WPA2-Pessoal
    BSSID 1                 : 11:22:33:44:55:66
         Sinal              : 48%
         Tipo de rádio      : 802.11n
         Banda              : 2,4 GHz
         Canal              : 6
    BSSID 2                 : 11:22:33:44:55:67
         Sinal              : 40%
         Banda              : 5 GHz
         Canal              : 44
SSID 2 : Vodafone-X
    BSSID 1                 : 22:22:33:44:55:66
         Sinal              : 70%
         Canal              : 5
SSID 3 : NOS-Y
    BSSID 1                 : 33:22:33:44:55:66
         Sinal              : 60%
         Canal              : 7
SSID 4 : Z
    BSSID 1                 : 44:22:33:44:55:66
         Sinal              : 55%
         Canal              : 6
`;
cp.execFile=(cmd,args,opts,cb)=>{let o='';if(cmd==='netsh')o=args[2]==='interfaces'?IF:NW;cb(null,Buffer.from(o,'latin1'),Buffer.alloc(0))};
Object.defineProperty(process,'platform',{value:'win32'});
const {readWifi}=require('../src/net/wifi');
const {diagnose}=require('../src/net/diagnose');
readWifi().then(w=>{console.log(JSON.stringify(w.link));console.log(w.neighbors.length, w.locationBlocked);
 const R={wifi:w,gateway:'192.168.1.1',router:{avg:9,jitter:6,loss:0},internet:{avg:25,median:24,jitter:3,loss:0},speed:{down:42,up:9,loadedLatency:140},traffic:{downMbps:2.2,upMbps:.3,procs:[{name:'onedrive',conns:4,bytes:0,kind:'sync'},{name:'epicgameslauncher',conns:2,bytes:0,kind:'games'}]},dns:{system:85,cloudflare:14,failed:0}};
 console.log(JSON.stringify(diagnose(R),null,0));});

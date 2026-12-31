//
//  MIDIPacketListReader.swift
//  TAMBOUR BATTERIE — lecture d'une liste de paquets CoreMIDI sans copie locale.
//
//  Correctif local sur @eugabrielsilva/capacitor-midi-device 8.0.1 : la version
//  amont copiait le premier paquet puis avançait avec MIDIPacketNext sur cette
//  copie. Un paquet CoreMIDI contenant plusieurs messages perdait donc les
//  suivants. Ici, le parcours part du pointeur d'origine et chaque paquet est
//  lu selon sa longueur réelle (les SysEx peuvent dépasser 256 octets).
//
import CoreMIDI

enum MIDIPacketListReader {
  /// Retourne, dans l'ordre, les octets de chaque paquet de la liste.
  static func read(_ packetList: UnsafePointer<MIDIPacketList>) -> [[UInt8]] {
    let count = Int(packetList.pointee.numPackets)
    guard count > 0,
          let firstPacketOffset = MemoryLayout<MIDIPacketList>.offset(of: \MIDIPacketList.packet),
          let dataOffset = MemoryLayout<MIDIPacket>.offset(of: \MIDIPacket.data) else {
      return []
    }

    var packets: [[UInt8]] = []
    packets.reserveCapacity(count)
    var packet = UnsafeRawPointer(packetList)
      .advanced(by: firstPacketOffset)
      .assumingMemoryBound(to: MIDIPacket.self)

    for _ in 0..<count {
      let length = Int(packet.pointee.length)
      if length > 0 {
        // MIDIPacket.data est déclaré comme un tuple de 256 octets, mais les
        // octets d'un paquet long se prolongent après ce tuple dans la liste.
        // On lit donc à l'adresse réelle des données, avec la longueur réelle.
        let data = UnsafeRawPointer(packet)
          .advanced(by: dataOffset)
          .assumingMemoryBound(to: UInt8.self)
        packets.append(Array(UnsafeBufferPointer(start: data, count: length)))
      } else {
        packets.append([])
      }
      packet = MIDIPacketNext(packet)
    }
    return packets
  }
}

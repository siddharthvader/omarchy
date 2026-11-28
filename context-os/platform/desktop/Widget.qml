import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui

BarWidget {
  id: root
  moduleName: "contextos.launcher"
  implicitWidth: title.implicitWidth + Style.space(24)
  implicitHeight: barSize
  Text {
    id: title
    anchors.centerIn: parent
    text: "Context OS"
    color: root.bar ? root.bar.barForeground : Commons.Color.foreground
    font.family: root.bar ? root.bar.fontFamily : Style.font.family
    font.pixelSize: Style.font.body
    font.bold: true
  }
  MouseArea {
    anchors.fill: parent
    cursorShape: Qt.PointingHandCursor
    onClicked: Quickshell.execDetached(["/usr/bin/context-os-shell"])
  }
}

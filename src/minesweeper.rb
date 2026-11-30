# frozen_string_literal: true

class Minesweeper
  SIZE = 5
  MINE_COUNT = 5
  CELLS = (0...SIZE * SIZE).freeze
  BUTTON_ID = /\Aminesweeper:(\d{1,2})\z/

  def initialize
    @mines = nil
    @revealed = []
    @hit_mine = false
  end

  def reveal(cell)
    return if finished? || !CELLS.cover?(cell) || @revealed.include?(cell)

    next_board = dup
    next_board.reveal_cell(cell)
    next_board
  end

  def finished?
    @hit_mine || won?
  end

  def content
    return '💥 You hit a mine. Game over.' if @hit_mine
    return '🎉 You cleared all the safe squares!' if won?

    "Minesweeper · #{MINE_COUNT} mines\nClick a square to reveal it."
  end

  def components
    view = Discordrb::Webhooks::View.new
    CELLS.each_slice(SIZE) do |cells|
      view.row do |row|
        cells.each do |cell|
          mine = finished? && @mines.include?(cell)
          revealed = @revealed.include?(cell)
          label = revealed ? nearby_mines(cell).to_s : '■'
          row.button(style: mine ? :danger : :secondary, label: mine ? '💣' : label,
                     custom_id: "minesweeper:#{cell}", disabled: finished? || revealed)
        end
      end
    end
    view
  end

  protected

  def reveal_cell(cell)
    @mines ||= (CELLS.to_a - [cell]).sample(MINE_COUNT)
    if @mines.include?(cell)
      @hit_mine = true
      return
    end

    @revealed = @revealed.dup
    pending = [cell]
    until pending.empty?
      square = pending.pop
      next if @revealed.include?(square)

      @revealed << square
      pending.concat(neighbors(square)) if nearby_mines(square).zero?
    end
  end

  private

  def won?
    @revealed.size == CELLS.size - MINE_COUNT
  end

  def nearby_mines(cell)
    (neighbors(cell) & @mines).size
  end

  def neighbors(cell)
    row, column = cell.divmod(SIZE)
    CELLS.select do |other|
      other_row, other_column = other.divmod(SIZE)
      other != cell && (row - other_row).abs <= 1 && (column - other_column).abs <= 1
    end
  end
end
